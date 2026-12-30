/** In-memory UI coordinator for the experimental message-only browser room.
 * No DOM, storage, clipboard, network or SDK imports at runtime. Inject them.
 */
import type { SignalingProvider } from "./signaling.js";
import type { BrowserPeerRoom, BrowserOwnerPeerRoom, BrowserRoomOptions } from "./peer-browser-room.js";
import { capturePeerRtcConfig, relayDeadlineExpired, type PeerIcePolicy } from "./peer-ice-config.js";
import { validCreateGrantToken } from "./http-signaling-protocol.js";
import type { SelectedPeerIcePath } from "./peer-sdk.js";
import { httpSignalingGuidance } from "./http-signaling.js";

type UiRoomOptions = BrowserRoomOptions & { readonly ice?: PeerIcePolicy };

const MAX_TEXT = 4000;
const MAX_TRANSCRIPT_COUNT = 100;
const MAX_TRANSCRIPT_CHARS = 100_000;
const MAX_INVITE = 2048;
export type RoomView = Readonly<{
  state: "idle" | "connecting" | "ready" | "reconnecting" | "closed";
  role: "owner" | "guest" | null;
  invite: string;
  transcript: readonly Readonly<{ sender: "owner" | "guest"; text: string }>[];
  sending: boolean;
  error: string;
  icePath: SelectedPeerIcePath | null;
}>;
export interface PeerRoomDependencies {
  provider: (endpoint: string, provisionToken?: string) => SignalingProvider;
  createOwner: (options: UiRoomOptions) => Promise<BrowserOwnerPeerRoom>;
  joinGuest: (invite: unknown, options: UiRoomOptions) => Promise<BrowserPeerRoom>;
  render: (view: RoomView) => void;
}
type Transcript = { sender: "owner" | "guest"; text: string };
function endpoint(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("Geçerli bir HTTPS sinyal adresi girin."); }
  if (value.length > 2048 || /[?#]/.test(value) || url.protocol !== "https:" || url.username || url.password ||
    url.pathname !== "/" || url.search || url.hash) throw new Error("Yalnızca HTTPS origin girin (yol, sorgu veya kullanıcı bilgisi olmadan).");
  return url.origin;
}
function validateText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_TEXT && value.trim().length > 0;
}
function safeIcePath(value: unknown): SelectedPeerIcePath | null {
  if (typeof value !== "object" || value === null) return null;
  const item=value as Record<string,unknown>;
  const kind=item.kind,local=item.local,remote=item.remote,protocol=item.localRelayProtocol;
  const candidate=(v:unknown)=>v==="host"||v==="srflx"||v==="prflx"||v==="relay";
  if ((kind!=="direct"&&kind!=="relay")||!candidate(local)||!candidate(remote)||
      (protocol!==null&&protocol!=="tls"&&protocol!=="tcp"&&protocol!=="udp")) return null;
  return {kind,local,remote,localRelayProtocol:protocol};
}
/** Human-readable, deliberately coarse path summary; never expose addresses or ICE credentials. */
export function selectedIcePathSummary(value: unknown): string {
  const path = safeIcePath(value);
  if (!path) return "Bağlantı yolu doğrulanamadı";
  if (path.kind === "direct") return "Doğrudan P2P yolu doğrulandı";
  return path.localRelayProtocol
    ? `TURN rölesi doğrulandı (${path.localRelayProtocol.toUpperCase()})`
    : "TURN rölesi doğrulandı";
}
export class PeerRoomController {
  readonly #deps: PeerRoomDependencies;
  #state: RoomView["state"] = "idle";
  #role: RoomView["role"] = null;
  #invite = "";
  #transcript: Transcript[] = [];
  #error = "";
  #sending = false;
  #icePath: SelectedPeerIcePath | null = null;
  #iceMode: PeerIcePolicy["mode"] = "host-only";
  #generation = 0;
  #relayExpiresAt?:number;
  #relayTimer?:ReturnType<typeof setTimeout>;
  #pathRevision = 0;
  #transportAvailable = true;
  #abort?: AbortController;
  #room?: BrowserPeerRoom;
  constructor(deps: PeerRoomDependencies) {
    this.#deps = deps;
    this.#render();
  }
  get view(): RoomView {
    this.#expiry();
    return { state: this.#state, role: this.#role, invite: this.#invite, sending: this.#sending,
      error: this.#error, icePath: this.#icePath, transcript: this.#transcript.map(m => ({ ...m })) };
  }
  #render(): void { try { this.#deps.render(this.view); } catch {} }
  #expiry():void { if(relayDeadlineExpired(this.#relayExpiresAt))this.#retire("closed","Geçici TURN süresi doldu; yeni oda ve güncel bilgiler gerekir."); }
  #setRelayDeadline(expiry:number|undefined):void {
    this.#relayExpiresAt=expiry;
    const generation=this.#generation;
    if(expiry!==undefined)this.#relayTimer=setTimeout(()=>{if(generation===this.#generation)this.#retire("closed","Geçici TURN süresi doldu; yeni oda ve güncel bilgiler gerekir.");},Math.max(0,expiry-Date.now()));
  }
  #live(generation: number): boolean { this.#expiry(); return generation === this.#generation && !this.#abort?.signal.aborted; }
  #clear(state: RoomView["state"], error = ""): void {
    this.#state = state; this.#role = null; this.#invite = ""; this.#transcript = [];
    this.#sending = false; this.#error = error;
    this.#icePath = null;
    this.#pathRevision++;
    this.#transportAvailable = true;
  }
  #retire(state: RoomView["state"], error = ""): void {
    const room = this.#room;
    clearTimeout(this.#relayTimer);this.#relayTimer=undefined;this.#relayExpiresAt=undefined;
    this.#generation++;
    this.#abort?.abort();
    this.#abort = undefined;
    this.#room = undefined;
    this.#clear(state, error);
    if (room) void room.close().catch(() => {});
    this.#render();
  }
  close(): void { this.#retire("closed"); }
  #begin(role: "owner" | "guest"): number {
    this.#retire("idle");
    this.#abort = new AbortController();
    this.#state = "connecting"; this.#role = role; this.#render();
    return this.#generation;
  }
  #connectionHelp(): string {
    if(this.#iceMode==="relay-only")return "Bağlantı kurulamadı veya kapandı. TLS TURN adresi/erişimi ve geçici credential süresini operatörle doğrulayın; relay-only modunda doğrudan bağlantıya geçiş yoktur.";
    if(this.#iceMode==="direct-preferred")return "Bağlantı kurulamadı veya kapandı. Açıkça girdiğiniz STUN/TLS TURN adresi ve varsa geçici TURN credential süresini, iki uçta da kontrol edin.";
    return "Bağlantı kurulamadı veya kapandı. İki uç aynı yerel ağda değilse operatörden geçici TLS TURN bilgisi alın ve her cihazda açıkça seçin.";
  }
  #append(message: Transcript): void {
    if (!validateText(message.text) || (message.sender !== "owner" && message.sender !== "guest")) return;
    this.#transcript.push({ ...message });
    let total = this.#transcript.reduce((sum, item) => sum + item.text.length, 0);
    while (this.#transcript.length > MAX_TRANSCRIPT_COUNT || total > MAX_TRANSCRIPT_CHARS) {
      total -= this.#transcript.shift()!.text.length;
    }
    this.#render();
  }
  #options(generation: number, provider: SignalingProvider, ice?: PeerIcePolicy): UiRoomOptions {
    return {
      signaling: provider, signal: this.#abort!.signal,
      ice,
      onMessage: message => {
        if (this.#live(generation) && (this.#state === "ready" || this.#state === "reconnecting") && message.sender !== this.#role) this.#append({ ...message });
      },
      onTransportAvailability: available => {
        if (!this.#live(generation) || this.#transportAvailable === available) return;
        this.#transportAvailable = available;
        this.#pathRevision++;
        this.#icePath = null;
        // During initial negotiation keep the authentication gate; the
        // ready promise will establish reconnecting or ready as appropriate.
        if (this.#state === "ready" && !available) {
          this.#state = "reconnecting";
          this.#render();
        } else if (this.#state === "reconnecting" && available) {
          this.#state = "ready";
          this.#error = "";
          this.#render();
          if (this.#room) this.#refreshIcePath(generation, this.#room);
        }
      },
      onState: state => {
        if (!this.#live(generation)) return;
        if (state === "closed") this.#retire("closed", this.#connectionHelp());
        // Only the room.ready promise authorizes the UI ready state. An early
        // transport-open or stale SDK callback cannot enable sending.
      },
    };
  }
  #refreshIcePath(generation: number, room: BrowserPeerRoom): void {
    const getPath = room.getSelectedIcePath;
    if (typeof getPath !== "function") return;
    const revision = ++this.#pathRevision;
    const current = () => this.#live(generation) && this.#room === room && this.#state === "ready" && revision === this.#pathRevision;
    // Native selected-pair stats can settle after authentication. Retry only
    // completed null observations, never wait for stats to enable sending.
    void (async () => {
      for(const delay of [0,150,300]) {
        if(delay)await new Promise<void>(resolve=>setTimeout(resolve,delay));
        if(!current())return;
        const timedOut = Symbol("ice-stats-timeout");
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeout = new Promise<typeof timedOut>(resolve => {timer=setTimeout(()=>resolve(timedOut),1000);});
          const path = await Promise.race([Promise.resolve().then(()=>getPath.call(room)),timeout]);
          if(path===timedOut||!current())return;
          this.#icePath=safeIcePath(path);this.#render();
          if(path!==null)return;
        } catch {return;}
        finally {if(timer!==undefined)clearTimeout(timer);}
      }
    })();
  }
  async #adopt(generation: number, pending: Promise<BrowserPeerRoom>, origin: string): Promise<void> {
    try {
      const room = await pending;
      if (!this.#live(generation)) { await room.close(); return; }
      this.#room = room;
      if (room.role !== this.#role) { this.#retire("closed", this.#connectionHelp()); return; }
      if (room.role === "owner") {
        const invitation = JSON.stringify({ v: 1, origin, invite: (room as BrowserOwnerPeerRoom).invite });
        if (!invitation || invitation.length > MAX_INVITE) { this.#retire("closed", this.#connectionHelp()); return; }
        this.#invite = invitation;
        this.#render();
      }
      await room.ready;
      if (!this.#live(generation)) { await room.close(); return; }
      if (room.state !== "ready") { this.#retire("closed", this.#connectionHelp()); return; }
      this.#state = this.#transportAvailable ? "ready" : "reconnecting";
      this.#invite = ""; this.#error = ""; this.#render();
      if (this.#state === "ready") this.#refreshIcePath(generation, room);
    } catch (error) {
      if (this.#live(generation)) this.#retire("closed", httpSignalingGuidance(error) ?? this.#connectionHelp());
    }
  }
  async create(origin: string, token: string, ice?: PeerIcePolicy): Promise<void> {
    let url: string, expiry:number|undefined;
    try { url = endpoint(origin); expiry=capturePeerRtcConfig(ice).relayExpiresAt; } catch (e) { this.#retire("idle", (e as Error).message); return; }
    if (!validCreateGrantToken(token)) { this.#retire("idle", "Operatörün verdiği, tek oda için kısa ömürlü create kodu gerekli. Global operatör secret'ını bu forma girmeyin."); return; }
    const generation = this.#begin("owner");
    this.#setRelayDeadline(expiry);
    this.#iceMode=ice?.mode??"host-only";
    // Keep only a tokenless provider for repeated requests. The provisioning
    // provider and secret are released after the one create call; no storage.
    const { provider } = this.#deps;
    let oneTimeToken: string | undefined = token;
    token = "";
    this.#abort!.signal.addEventListener("abort", () => { oneTimeToken = undefined; }, { once: true });
    try {
      const ordinary = provider(url);
      const provisioning: SignalingProvider = {
        create: async () => {
          const secret = oneTimeToken;
          oneTimeToken = undefined;
          if (!secret || !this.#live(generation)) throw new Error("Provisioning unavailable.");
          return provider(url, secret).create();
        },
        join: req => ordinary.join(req),
        publish: (cap, description) => ordinary.publish(cap, description),
        poll: cap => ordinary.poll(cap),
        close: cap => ordinary.close(cap),
      };
      await this.#adopt(generation, this.#deps.createOwner(this.#options(generation, provisioning, ice)), url);
    } catch {
      if (this.#live(generation)) this.#retire("closed", this.#connectionHelp());
    } finally { oneTimeToken = undefined; }
  }
  async join(origin: string, rawInvite: string, ice?: PeerIcePolicy): Promise<void> {
    let url: string, invitation: unknown, expiry:number|undefined;
    try {
      url = endpoint(origin);
      expiry=capturePeerRtcConfig(ice).relayExpiresAt;
      if (!rawInvite.length || rawInvite.length > MAX_INVITE) throw new Error("Davet kodu geçersiz veya çok uzun.");
      try {
        const parsed: unknown = JSON.parse(rawInvite);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
        const envelope = parsed as Record<string, unknown>;
        if (Object.keys(envelope).length !== 3 || envelope.v !== 1 ||
          !Object.hasOwn(envelope, "origin") || !Object.hasOwn(envelope, "invite") ||
          typeof envelope.origin !== "string" || endpoint(envelope.origin) !== envelope.origin ||
          typeof envelope.invite !== "object" || envelope.invite === null || Array.isArray(envelope.invite)) throw new Error();
        if (envelope.origin !== url) throw new Error("Davetin sinyal adresi girilen HTTPS adresiyle eşleşmiyor.");
        invitation = envelope.invite;
      } catch (error) {
        if (error instanceof Error && error.message === "Davetin sinyal adresi girilen HTTPS adresiyle eşleşmiyor.") throw error;
        throw new Error("Davet kodu geçersiz. Bu sayfa adres içeren UI davetini bekler.");
      }
    } catch (e) { this.#retire("idle", (e as Error).message); return; }
    rawInvite = "";
    const generation = this.#begin("guest");
    this.#setRelayDeadline(expiry);
    this.#iceMode=ice?.mode??"host-only";
    try { await this.#adopt(generation, this.#deps.joinGuest(invitation, this.#options(generation, this.#deps.provider(url), ice)), url); }
    catch { if (this.#live(generation)) this.#retire("closed", this.#connectionHelp()); }
  }
  async send(text: string): Promise<boolean> {
    this.#expiry();
    if (!validateText(text) || this.#state !== "ready" || !this.#room || !this.#role || this.#sending) return false;
    const room = this.#room, generation = this.#generation, role = this.#role;
    this.#sending = true; this.#error = ""; this.#render();
    try {
      await room.send(text);
      if (!this.#live(generation) || (this.#state !== "ready" && this.#state !== "reconnecting")) return false;
      this.#append({ sender: role, text });
      return true;
    } catch {
      if (this.#live(generation)) {
        this.#error = "Mesaj gönderilemedi. Bağlantıyı veya tampon sınırını kontrol edin.";
        this.#render();
      }
      return false;
    } finally {
      if (this.#live(generation)) { this.#sending = false; this.#render(); }
    }
  }
}
