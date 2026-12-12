import { RoomRecord, ConnectionRecord } from "./records.js";
import { ServerMessage } from "core/protocol.js";

/**
 * Delayed messages on the timer queue. Every one carries `timerSteps`: how many timer messages in a row have run
 * since the last real human action (a message sent while handling a human action carries 1). See MAX_TIMER_STEPS in gameFlow.ts.
 * `dueAt` is when it should be acted on; a time-out's `stamp` is the question's dueAt when it was sent, so a time-out left
 * over from before a pause is recognised as stale.
 */
export type TimerMessage =
  | { kind: "turnTimeout"; roomCode: string; playerId: number; turnSeq: number; stamp: number; dueAt: number; timerSteps: number }
  | { kind: "botStep"; roomCode: string; turnSeq: number; dueAt: number; timerSteps: number };

/**
 * All outside effects the handlers need, behind one interface. Production uses the AWS clients (awsDeps.ts);
 * tests use an in-memory fake (tests/fakeDeps.ts) so whole games can be played without any network.
 */
export interface Deps {
  getRoom(roomCode: string): Promise<RoomRecord | null>;
  /** Saves only if the stored copy still has room.version (version 0: it does not exist yet) and bumps room.version; otherwise throws ConflictError. Handlers call saveRoom, not this. */
  putRoom(room: RoomRecord): Promise<void>;
  getConnection(connectionId: string): Promise<ConnectionRecord | null>;
  putConnection(record: ConnectionRecord): Promise<void>;
  deleteConnection(connectionId: string): Promise<void>;
  /** Sends a message to one connection; a connection that is already gone is not an error. */
  postToConnection(connectionId: string, message: ServerMessage): Promise<void>;
  /** Puts a message on the timer queue, delivered after about `delayMs` (whole seconds, at most 15 minutes). No cancel: a message that arrives after the game moved on is recognised as stale. */
  sendTimer(message: TimerMessage, delayMs: number): Promise<void>;
  /** Adds `by` (0 = just read) to a usage counter and returns the new total. Counters expire by themselves after `ttlSeconds`. Used for the per-address limits (lib/limits.ts). */
  bumpCounter(key: string, by: number, ttlSeconds: number): Promise<number>;
  /** The secret salt mixed into every address hash; made once and then kept. */
  getIpSalt(): Promise<string>;
}

export async function broadcastToRoom(deps: Deps, room: RoomRecord, message: ServerMessage): Promise<void> {
  await Promise.all(room.players.filter((p) => p.connected && p.connectionId).map((p) => deps.postToConnection(p.connectionId as string, message)));
}
export async function sendToPlayer(deps: Deps, room: RoomRecord, playerId: number, message: ServerMessage): Promise<void> {
  const p = room.players.find((x) => x.id === playerId);
  if (p?.connected && p.connectionId) await deps.postToConnection(p.connectionId, message);
}
