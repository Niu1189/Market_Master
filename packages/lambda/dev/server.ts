/**
 * Local stand-in for AWS, for trying the page with real WebSocket play: the same handlers as the Lambda, with rooms and
 * connections in memory and the timer queue as setTimeout. Run: npm run dev (port 8787). Not deployed anywhere.
 */
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import type { ClientMessage, ServerMessage } from "core/protocol.js";
import { ConflictError } from "../src/lib/roomStore.js";
import type { ConnectionRecord, RoomRecord } from "../src/lib/records.js";
import type { Deps, TimerMessage } from "../src/lib/deps.js";
import { MAX_MESSAGE_BYTES } from "../src/lib/limits.js";
import { dispatchClientMessage } from "../src/handlers/dispatch.js";
import { handleDisconnect, handleTimerMessage } from "../src/handlers/messageHandlers.js";

const rooms = new Map<string, string>();
const conns = new Map<string, ConnectionRecord>();
const sockets = new Map<string, WebSocket>();

const deps: Deps = {
  async getRoom(code) { const s = rooms.get(code); return s ? (JSON.parse(s) as RoomRecord) : null; },
  async putRoom(room) {
    const cur = rooms.get(room.roomCode);
    if ((cur ? (JSON.parse(cur) as RoomRecord).version : 0) !== room.version) throw new ConflictError();
    room.version += 1; rooms.set(room.roomCode, JSON.stringify(room));
  },
  async getConnection(id) { return conns.get(id) ?? null; },
  async putConnection(r) { conns.set(r.connectionId, r); },
  async deleteConnection(id) { conns.delete(id); },
  async postToConnection(id, m: ServerMessage) { const s = sockets.get(id); if (s && s.readyState === WebSocket.OPEN) s.send(JSON.stringify(m)); },
  async bumpCounter() { return 0; },
  async getIpSalt() { return "dev"; },
  async sendTimer(msg: TimerMessage, delayMs) {
    setTimeout(() => { handleTimerMessage(deps, msg).catch((e) => console.error("[timer]", e)); }, delayMs);
  },
};

const port = Number(process.env.PORT ?? 8787);
const wss = new WebSocketServer({ port });
wss.on("connection", (ws) => {
  const id = randomUUID();
  sockets.set(id, ws);
  ws.on("message", (data) => {
    if (Buffer.byteLength(String(data)) > MAX_MESSAGE_BYTES) { ws.send(JSON.stringify({ type: "error", message: "Message too large." })); return; }
    let msg: ClientMessage;
    try { msg = JSON.parse(String(data)); } catch { ws.send(JSON.stringify({ type: "error", message: "Malformed message." })); return; }
    dispatchClientMessage(deps, id, msg).catch((e) => console.error(e));
  });
  ws.on("close", () => { sockets.delete(id); handleDisconnect(deps, id).catch((e) => console.error(e)); });
});
console.log(`Market Master dev server on ws://localhost:${port}`);
