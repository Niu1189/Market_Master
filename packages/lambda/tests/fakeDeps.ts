import { ConnectionRecord, RoomRecord } from "../src/lib/records.js";
import { Deps, TimerMessage } from "../src/lib/deps.js";
import { ConflictError } from "../src/lib/roomStore.js";
import type { ClientMessage, ServerMessage } from "core/protocol.js";
import { dispatchClientMessage } from "../src/handlers/dispatch.js";
import type { ReqContext } from "../src/lib/limits.js";
import { handleDisconnect, handleTimerMessage } from "../src/handlers/messageHandlers.js";

/** In-memory stand-ins for DynamoDB, the WebSocket API and the timer queue. Rooms are stored as JSON, as in the real table. */
export class FakeDeps implements Deps {
  rooms = new Map<string, string>();
  conns = new Map<string, ConnectionRecord>();
  inbox = new Map<string, ServerMessage[]>();
  queue: { msg: TimerMessage; at: number }[] = [];
  puts = 0;
  counters = new Map<string, number>();
  async getRoom(code: string) { const s = this.rooms.get(code); return s ? (JSON.parse(s) as RoomRecord) : null; }
  async putRoom(room: RoomRecord) {
    const cur = this.rooms.get(room.roomCode);
    const curV = cur ? (JSON.parse(cur) as RoomRecord).version : 0;
    if (curV !== room.version) throw new ConflictError();
    room.version += 1; this.puts++;
    this.rooms.set(room.roomCode, JSON.stringify(room));
  }
  async getConnection(id: string) { return this.conns.get(id) ?? null; }
  async putConnection(r: ConnectionRecord) { this.conns.set(r.connectionId, r); }
  async deleteConnection(id: string) { this.conns.delete(id); }
  async postToConnection(id: string, m: ServerMessage) { const a = this.inbox.get(id) ?? []; a.push(JSON.parse(JSON.stringify(m))); this.inbox.set(id, a); }
  async sendTimer(msg: TimerMessage, delayMs: number) { this.queue.push({ msg: JSON.parse(JSON.stringify(msg)), at: Date.now() + delayMs }); }

  async bumpCounter(key: string, by: number) { const n = (this.counters.get(key) ?? 0) + by; this.counters.set(key, n); return n; }
  async getIpSalt() { return "test-salt"; }

  room(code: string): RoomRecord { return JSON.parse(this.rooms.get(code)!); }
  /** Delivers the next timer message as the real queue would: after its delay. Returns false when the queue is empty. */
  async tick(): Promise<boolean> {
    if (!this.queue.length) return false;
    this.queue.sort((a, b) => a.at - b.at);
    const { msg, at } = this.queue.shift()!;
    if (at > Date.now()) vi_setTime(at);
    await handleTimerMessage(this, msg);
    return true;
  }
}
let vi_setTime: (t: number) => void = () => {};
export function setClock(f: (t: number) => void) { vi_setTime = f; }

export class Client {
  roomCode = ""; id = -1; token = "";
  constructor(public deps: FakeDeps, public conn: string) {}
  get msgs() { return this.deps.inbox.get(this.conn) ?? []; }
  ctx: ReqContext = {};
  async send(m: ClientMessage) { await dispatchClientMessage(this.deps, this.conn, m, this.ctx); this.absorb(); }
  absorb() { for (const m of this.msgs) if (m.type === "joined") { this.id = m.playerId; this.token = m.sessionToken; this.roomCode = m.roomCode; } }
  last<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].type === type) return this.msgs[i] as Extract<ServerMessage, { type: T }>;
    return undefined;
  }
  all<T extends ServerMessage["type"]>(type: T) { return this.msgs.filter((m) => m.type === type) as Extract<ServerMessage, { type: T }>[]; }
  async drop() { await handleDisconnect(this.deps, this.conn); }
}
