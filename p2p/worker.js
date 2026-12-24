// Tanıştırma servisi: yalnızca WebRTC bağlantı bilgisini iletir, sohbet mesajı taşımaz.
import { DurableObject } from "cloudflare:workers";

const CODE = /^[A-Z2-9]{8}$/;
const MAX_GUESTS = 7;
const MAX_SIGNAL_CHARS = 16_000;
const MAX_SIGNALS_PER_SOCKET = 200;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/signal") return new Response("Bulunamadı", { status: 404 });
    const code = url.searchParams.get("room") ?? "";
    if (!CODE.test(code)) return new Response("Geçersiz oda kodu", { status: 400 });
    const { success } = await env.SIGNAL_LIMIT.limit({
      key: request.headers.get("CF-Connecting-IP") ?? "local",
    });
    if (!success) return new Response("Çok fazla deneme", { status: 429 });
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket gerekli", { status: 426 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
  },
};

export class Room extends DurableObject {
  async fetch(request) {
    const role = new URL(request.url).searchParams.get("role") === "host" ? "host" : "guest";
    const [client, server] = Object.values(new WebSocketPair());
    const host = this.ctx.getWebSockets("host")[0];
    let error;
    if (role === "host" && host) error = "Bu kodla açık bir oda var.";
    if (role === "guest" && !host) error = "Oda bulunamadı veya kapalı.";
    if (role === "guest" && this.ctx.getWebSockets("guest").length >= MAX_GUESTS) error = "Oda dolu.";
    if (error) {
      server.accept();
      server.send(JSON.stringify({ type: "error", message: error }));
      server.close(1008, "rejected");
      return new Response(null, { status: 101, webSocket: client });
    }
    const id = crypto.randomUUID();
    this.ctx.acceptWebSocket(server, [role, id]);
    server.serializeAttachment({ id, role, count: 0 });
    if (role === "guest") host.send(JSON.stringify({ type: "join", from: id }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket, raw) {
    const me = socket.deserializeAttachment();
    me.count += 1;
    socket.serializeAttachment(me);
    if (typeof raw !== "string" || raw.length > MAX_SIGNAL_CHARS || me.count > MAX_SIGNALS_PER_SOCKET) {
      socket.close(1008, "limit");
      return;
    }
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    if (message?.type !== "signal") return;
    // Misafir yalnızca oda sahibine; oda sahibi yalnızca bir misafire gönderebilir.
    const target = me.role === "guest"
      ? this.ctx.getWebSockets("host")[0]
      : this.ctx.getWebSockets(String(message.to)).find((s) => s.deserializeAttachment().role === "guest");
    target?.send(JSON.stringify({ type: "signal", from: me.id, data: message.data }));
  }

  webSocketClose(socket) {
    if (socket.deserializeAttachment().role !== "host") return;
    for (const guest of this.ctx.getWebSockets("guest")) guest.close(1001, "host-left");
  }
}
