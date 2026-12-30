/**
 * Browser/host WebRTC negotiation adapter. Does not import Node crypto or
 * persist messages. Inject a signaling provider; no default STUN/TURN servers,
 * URLs, account credentials, or network signaling service.
 */
import type { SignalingProvider, SignalingCapability, SignalingJoin, SignalDescription } from "./signaling.js";
import { validateRelayDeadline, relayDeadlineExpired } from "./peer-ice-config.js";
import { cleanDataChannelSignal } from "./peer-sdp.js";

const LABEL = "uap-peer-v1";
const MAX_TIMEOUT = 5 * 60_000;
const DEFAULT_POLL_MS = 750;
const MAX_POLL_MS = 5000;
const DEFAULT_DISCONNECT_GRACE_MS = 10_000;
const MAX_DISCONNECT_GRACE_MS = 60_000;

export interface NegotiationOptions {
  signaling: SignalingProvider;
  /** Called synchronously before normal message delivery (owner creation / guest datachannel event).
   * Attach the local encrypted session here; do not send unencrypted data. */
  onChannel: (channel: RTCDataChannel, context: Readonly<{ connectionId: string }>) => void;
  /** Explicit opt-in ICE configuration; omitted means host candidates only. */
  rtcConfig?: RTCConfiguration;
  /** Earliest actual deadline of all configured TURN credentials; local only. */
  relayExpiresAt?: number;
  rtcFactory?: (config: RTCConfiguration) => RTCPeerConnection;
  timeoutMs?: number;
  /** Initial interval after an empty poll; specifying this alone preserves
   * the previous fixed-delay behavior. Default: 750ms with adaptive backoff. */
  pollIntervalMs?: number;
  /** Cap for doubling after empty polls, 100–5000ms and >= initial interval.
   * Defaults to 5000ms when the initial interval is omitted; otherwise fixed. */
  maxPollIntervalMs?: number;
  /** Disconnected may recover without restarting the room, but never indefinitely. */
  disconnectGraceMs?: number;
  /** False during a known transport outage; no application payload is carried here. */
  onTransportAvailability?: (available: boolean) => void;
  signal?: AbortSignal;
  onClosed?: () => void;
}
export interface NegotiatedEndpoint {
  readonly connection: RTCPeerConnection;
  readonly channel: RTCDataChannel;
  close(): Promise<void>;
}
export interface OwnerNegotiation {
  readonly join: SignalingJoin;
  readonly expiresAt: number;
  /** Begin receiving the guest answer immediately; this promise is one-shot. */
  readonly ready: Promise<NegotiatedEndpoint>;
  close(): Promise<void>;
}

export class NoIceCandidatesError extends Error {
  constructor() { super("No eligible WebRTC ICE candidates were gathered."); }
}

function fail(): never { throw new Error("Peer negotiation failed, closed or timed out."); }
function validOptions(options: NegotiationOptions) {
  const timeoutMs = options.timeoutMs ?? MAX_TIMEOUT;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
  const maxPollIntervalMs = options.maxPollIntervalMs ?? (options.pollIntervalMs === undefined ? MAX_POLL_MS : pollIntervalMs);
  const disconnectGraceMs = options.disconnectGraceMs ?? DEFAULT_DISCONNECT_GRACE_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT ||
    !Number.isInteger(pollIntervalMs) || pollIntervalMs < 100 || pollIntervalMs > MAX_POLL_MS ||
    !Number.isInteger(maxPollIntervalMs) || maxPollIntervalMs < pollIntervalMs || maxPollIntervalMs > MAX_POLL_MS ||
    !Number.isInteger(disconnectGraceMs) || disconnectGraceMs < 1 || disconnectGraceMs > MAX_DISCONNECT_GRACE_MS) fail();
  return { timeoutMs, pollIntervalMs, maxPollIntervalMs, disconnectGraceMs };
}
function checkSignal(description: SignalDescription, expected: "offer" | "answer"): SignalDescription {
  const clean = cleanDataChannelSignal(description);
  if (clean.type !== expected) fail();
  return clean;
}
function transportConnected(peer: RTCPeerConnectionState, ice: RTCIceConnectionState | undefined): boolean {
  return peer === "connected" && (ice === undefined || ice === "connected" || ice === "completed");
}
function config(options: NegotiationOptions): RTCConfiguration {
  // Explicitly disable use of a prebuilt ICE candidate pool.
  return { ...(options.rtcConfig ?? {}), iceCandidatePoolSize: 0 };
}

class NegotiationScope {
  readonly pc: RTCPeerConnection;
  readonly options: NegotiationOptions;
  readonly pollMs: number;
  readonly maxPollMs: number;
  readonly #controller = new AbortController();
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  readonly #detach = new Set<() => void>();
  #deadline?: ReturnType<typeof setTimeout>;
  #relayTimer?: ReturnType<typeof setTimeout>;
  #disconnectTimer?: ReturnType<typeof setTimeout>;
  #transportAvailable = true;
  #capability?: SignalingCapability;
  #mailboxCleanup?: Promise<void>;
  #channel?: RTCDataChannel;
  #closed = false;
  #cleanup?: Promise<void>;
  #resolved = false;
  readonly #observeTransportState: () => void;
  readonly #channelPromise: Promise<RTCDataChannel>;
  #resolveChannel!: (value: RTCDataChannel) => void;
  constructor(options: NegotiationOptions) {
    const validated = validOptions(options);
    validateRelayDeadline(options.rtcConfig, options.relayExpiresAt);
    const { rtcConfig: _rtcConfig, rtcFactory: _rtcFactory, ...lifecycleOptions } = options;
    const { signal } = lifecycleOptions;
    this.options = lifecycleOptions; this.pollMs = validated.pollIntervalMs; this.maxPollMs = validated.maxPollIntervalMs;
    if (signal?.aborted) fail();
    this.pc = (options.rtcFactory ?? (c => new RTCPeerConnection(c)))(config(options));
    this.#channelPromise = new Promise(resolve => { this.#resolveChannel = resolve; });
    this.#deadline = setTimeout(() => { void this.close(); }, validated.timeoutMs);
    if (options.relayExpiresAt!==undefined) this.#relayTimer=setTimeout(()=>{void this.close();},Math.max(0,options.relayExpiresAt-Date.now()));
    const external = () => { void this.close(); };
    signal?.addEventListener("abort", external, { once: true });
    this.#detach.add(() => signal?.removeEventListener("abort", external));
    const state = () => {
      if (!this.#live()) return;
      const peer = this.pc.connectionState, ice = this.pc.iceConnectionState;
      if (peer === "failed" || peer === "closed" || ice === "failed" || ice === "closed") { void this.close(); return; }
      const connected = transportConnected(peer, ice);
      // A negotiated transport may transition directly to checking/connecting
      // during network changes, without a preceding disconnected event.
      // Once open, treat every non-connected state as an outage, including
      // mixed peer/ICE states. Do not queue application messages during it.
      if (peer === "disconnected" || ice === "disconnected" || (this.#resolved && !connected)) {
        if (this.#transportAvailable) {
          this.#transportAvailable = false;
          try { lifecycleOptions.onTransportAvailability?.(false); } catch {}
        }
        if (this.#closed) return;
        // Do not extend this deadline on repeat disconnected/checking events.
        if (!this.#disconnectTimer) this.#disconnectTimer = setTimeout(() => { void this.close(); }, validated.disconnectGraceMs);
      } else if (!this.#transportAvailable && connected) {
        clearTimeout(this.#disconnectTimer); this.#disconnectTimer = undefined;
        this.#transportAvailable = true;
        try { lifecycleOptions.onTransportAvailability?.(true); } catch {}
      }
    };
    this.#observeTransportState = state;
    this.pc.addEventListener("connectionstatechange", state);
    this.pc.addEventListener("iceconnectionstatechange", state);
    this.#detach.add(() => this.pc.removeEventListener("connectionstatechange", state));
    this.#detach.add(() => this.pc.removeEventListener("iceconnectionstatechange", state));
    // The injected factory can synchronously abort before the external
    // listener was registered. Do not leave a new socket or signaling slot
    // alive in that case; all listeners are installed before cleanup.
    if (signal?.aborted || relayDeadlineExpired(options.relayExpiresAt)) void this.close();
  }
  #live(): boolean {
    if (!this.#closed && relayDeadlineExpired(this.options.relayExpiresAt)) void this.close();
    return !this.#closed;
  }
  check(): void { if (!this.#live()) fail(); }
  setCapability(capability: SignalingCapability): void {
    if (!this.#live()) {
      // A slow provider may resolve after timeout. Best-effort revoke its
      // newly acquired capability; TTL is the final mailbox safeguard.
      void Promise.resolve().then(() => this.options.signaling.close(capability)).catch(() => {});
      fail();
    }
    this.#capability = capability;
  }
  wait<T>(work: Promise<T>): Promise<T> {
    // Attach rejection handling even if abort has already occurred.
    return new Promise<T>((resolve, reject) => {
      const signal = this.#controller.signal;
      const abort = () => { cleanup(); reject(new Error("Peer negotiation failed, closed or timed out.")); };
      const cleanup = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      work.then(v => {
        cleanup();
        if (signal.aborted || !this.#live()) reject(new Error("Peer negotiation failed, closed or timed out."));
        else resolve(v);
      }, () => { cleanup(); reject(new Error("Peer negotiation failed, closed or timed out.")); });
      if (signal.aborted) abort();
    });
  }
  sleep(ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout>;
    const delay = new Promise<void>(resolve => {
      timer = setTimeout(() => { this.#timers.delete(timer); resolve(); }, ms);
      this.#timers.add(timer);
    });
    return this.wait(delay).finally(() => { clearTimeout(timer); this.#timers.delete(timer); });
  }
  accept(channel: RTCDataChannel): void {
    if (!this.#live() || this.#channel || channel.label !== LABEL || channel.protocol !== LABEL ||
      !channel.ordered || channel.maxRetransmits !== null || channel.maxPacketLifeTime !== null) {
      try { channel.close(); } catch {}
      void this.close();
      return;
    }
    this.#channel = channel;
    const closed = () => { void this.close(); };
    channel.addEventListener("close", closed);
    channel.addEventListener("error", closed);
    this.#detach.add(() => {
      channel.removeEventListener("close", closed);
      channel.removeEventListener("error", closed);
    });
    try {
      if (!this.#capability) fail();
      this.options.onChannel(channel, { connectionId: this.#capability.connectionId });
    }
    catch { void this.close(); return; }
    if (!this.#live() || channel.readyState === "closed" || channel.readyState === "closing") {
      void this.close(); return;
    }
    this.#resolveChannel(channel);
  }
  async local(type: "offer" | "answer"): Promise<SignalDescription> {
    this.check();
    const description = await this.wait(type === "offer" ? this.pc.createOffer() : this.pc.createAnswer());
    this.check();
    await this.wait(this.pc.setLocalDescription(description));
    // Non-trickle: one completed description per role.
    await this.eventUntil(this.pc, "icegatheringstatechange", () => this.pc.iceGatheringState === "complete");
    const sdp = this.pc.localDescription;
    if (!sdp) fail();
    if (!/^a=candidate:/m.test(sdp.sdp)) throw new NoIceCandidatesError();
    return checkSignal({ type, sdp: sdp.sdp }, type);
  }
  async poll(type: "offer" | "answer"): Promise<SignalDescription> {
    const capability = this.#capability;
    if (!capability) fail();
    // Always poll immediately, then back off on empty (not error) responses.
    // Each wait remains cancellable by the original negotiation deadline,
    // owner close or abort. Never extend signaling TTL or retry denials.
    let interval = this.pollMs;
    while (true) {
      this.check();
      const description = await this.wait(this.options.signaling.poll(capability));
      if (description !== null) return checkSignal(description, type);
      await this.sleep(interval);
      interval = Math.min(this.maxPollMs, interval * 2);
    }
  }
  async eventUntil(target: EventTarget, events: string | readonly string[], condition: () => boolean): Promise<void> {
    this.check();
    if (condition()) return;
    const names = typeof events === "string" ? [events] : events;
    let check = () => {};
    const promise = new Promise<void>(resolve => {
      check = () => { if (this.#live() && condition()) resolve(); };
      for (const event of names) target.addEventListener(event, check);
      check();
    });
    try { await this.wait(promise); }
    finally { for (const event of names) target.removeEventListener(event, check); }
  }
  listenForChannels(): void {
    const receive = (event: RTCDataChannelEvent) => this.accept(event.channel);
    this.pc.addEventListener("datachannel", receive);
    this.#detach.add(() => this.pc.removeEventListener("datachannel", receive));
  }
  async endpoint(): Promise<NegotiatedEndpoint> {
    const channel = await this.wait(this.#channelPromise);
    await this.eventUntil(channel, "open", () => channel.readyState === "open");
    this.check();
    if (this.#resolved) fail();
    // SCTP can open before Chromium delivers the aggregate peer/ICE state.
    // That initial connecting transition is not an established outage.
    // Keep the original negotiation deadline until both states confirm;
    // terminal/disconnected events still use the existing observer.
    const connected = () => transportConnected(this.pc.connectionState, this.pc.iceConnectionState);
    while (true) {
      this.#observeTransportState();
      this.check();
      if (connected()) break;
      await this.eventUntil(this.pc, ["connectionstatechange", "iceconnectionstatechange"], connected);
    }
    if (channel.readyState !== "open" || this.#resolved) fail();
    this.#resolved = true;
    clearTimeout(this.#deadline);
    // Re-read established transport state to fence a genuine late outage.
    this.#observeTransportState();
    this.check();
    return { connection: this.pc, channel, close: () => this.close() };
  }
  /** Once the owner has consumed the answer and established the RTC data
   * channel, signaling has no further role. Retire the ephemeral mailbox
   * without waiting on network I/O before exposing the local transport.
   * Closing the room shares an in-flight cleanup or retries a prior failure. */
  retireMailbox(): Promise<void> {
    if (this.#mailboxCleanup) return this.#mailboxCleanup;
    const cap = this.#capability;
    if (!cap) return Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = Promise.resolve().then(() => this.options.signaling.close(cap)).then(
      () => { if (this.#capability === cap) this.#capability = undefined; },
      () => { /* Preserve capability for a later close retry. TTL remains the fallback. */ },
    );
    const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, 3000); });
    const pending = Promise.race([attempt, deadline]).finally(() => {
      clearTimeout(timer);
      if (this.#mailboxCleanup === pending) this.#mailboxCleanup = undefined;
    });
    this.#mailboxCleanup = pending;
    return pending;
  }
  close(): Promise<void> {
    if (this.#closed) return this.#cleanup ?? Promise.resolve();
    this.#closed = true;
    clearTimeout(this.#deadline);
    clearTimeout(this.#relayTimer); this.#relayTimer = undefined;
    clearTimeout(this.#disconnectTimer); this.#disconnectTimer = undefined;
    // Establish the cleanup promise before closing native transport: synchronous
    // event callbacks may re-enter close(), which must share this same promise.
    let finish!: () => void;
    this.#cleanup = new Promise<void>(resolve => { finish = resolve; });
    this.#controller.abort();
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    for (const remove of this.#detach) remove();
    this.#detach.clear();
    try { this.#channel?.close(); } catch {}
    try { this.pc.close(); } catch {}
    try { this.options.onClosed?.(); } catch {}
    // Cleanup of the ephemeral signaling mailbox is best effort only. The
    // transport has already closed, and a compliant provider enforces TTL.
    void this.retireMailbox().then(finish, finish);
    return this.#cleanup;
  }
}

/** Allocate an owner-only signaling slot and publish a completed data-channel offer.
 * The returned join ticket is distinct from the private end-to-end invitation.
 * ready resolves to an open transport, NOT an authenticated PeerDataSession.
 */
export async function prepareOwnerNegotiation(options: NegotiationOptions): Promise<OwnerNegotiation> {
  const scope = new NegotiationScope(options);
  try {
    scope.check();
    const created = await scope.wait(options.signaling.create().then(c => {
      scope.setCapability(c.owner); return c;
    }));
    scope.listenForChannels();
    const channel = scope.pc.createDataChannel(LABEL, { ordered: true, protocol: LABEL });
    scope.accept(channel);
    scope.check();
    const offer = await scope.local("offer"); scope.check();
    await scope.wait(options.signaling.publish(created.owner, offer));
    const ready = (async () => {
      try {
        const answer = await scope.poll("answer");
        scope.check();
        await scope.wait(scope.pc.setRemoteDescription(answer));
        const endpoint = await scope.endpoint();
        // Only the owner retires an established mailbox here: the answer
        // has already been read, and no additional signal is needed. This
        // removes SDP and frees capacity while peers continue locally.
        void scope.retireMailbox();
        return endpoint;
      } catch { await scope.close(); fail(); }
    })();
    // The caller may first have to display/send the join ticket. Avoid
    // unhandled rejections while they are waiting; preserve the promise result.
    void ready.catch(() => {});
    return { join: { ...created.join }, expiresAt: created.expiresAt, ready, close: () => scope.close() };
  } catch (error) {
    await scope.close();
    if (error instanceof NoIceCandidatesError) throw error;
    fail();
  }
}

/** Consume the one-time guest ticket and exchange the answer; attach the local
 * encrypted adapter via onChannel. No chat payload reaches signaling.
 */
export async function joinGuestNegotiation(join: SignalingJoin, options: NegotiationOptions): Promise<NegotiatedEndpoint> {
  const scope = new NegotiationScope(options);
  try {
    scope.check();
    const capability = await scope.wait(options.signaling.join(join).then(cap => {
      scope.setCapability(cap); return cap;
    }));
    scope.listenForChannels();
    const offer = await scope.poll("offer");
    scope.check();
    await scope.wait(scope.pc.setRemoteDescription(offer));
    const answer = await scope.local("answer"); scope.check();
    await scope.wait(options.signaling.publish(capability, answer));
    return await scope.endpoint();
  } catch (error) {
    await scope.close();
    if (error instanceof NoIceCandidatesError) throw error;
    fail();
  }
}
