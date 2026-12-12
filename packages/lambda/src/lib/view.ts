import { PRICE } from "core/index.js";
import type { PublicPlayerInfo, SeatState, ServerMessage, QuestionInfo, WaitingInfo } from "core/protocol.js";
import type { GameEvent } from "core/index.js";
import { RoomRecord, unpackCheckpoint } from "./records.js";

/** Others can nudge a human after this long into a question (or half of its clock, whichever is shorter: the roll only lasts 15 s). */
export const NUDGE_AFTER_MS = 30_000;
/** Pauses each player may use per game, and how long one lasts (as in Badam Saat, where the limit is per round). */
export const PAUSES_PER_GAME = 2;
export const PAUSE_MS = 3 * 60_000;

export function nudgeDelayMs(seconds: number): number { return Math.min(NUDGE_AFTER_MS, (seconds * 1000) / 2); }

export function publicPlayers(room: RoomRecord): PublicPlayerInfo[] {
  return room.players.map((p) => ({ id: p.id, name: p.name, connected: p.connected, isBot: p.isBot, level: p.level }));
}

export function roomUpdateMessage(room: RoomRecord): ServerMessage {
  return { type: "room_update", roomCode: room.roomCode, hostId: room.hostId, players: publicPlayers(room), status: room.status === "closed" ? "ended" : room.status, turnTimerSeconds: room.turnTimerSeconds };
}

export function seatStates(room: RoomRecord): SeatState[] {
  if (!room.checkpoint) return [];
  const cp = unpackCheckpoint(room.checkpoint);
  return cp.players.map((g) => {
    const p = room.players[g.seat];
    return { id: g.seat, name: p.name, cash: g.cash, pos: g.pos, cards: g.cards, netWorth: g.out ? 0 : g.cash + PRICE * g.cards.length, out: g.out, skip: g.skip, isBot: p.isBot, level: p.level, connected: p.connected };
  });
}

/** The seat whose turn comes next in a checkpoint (skipping bankrupt seats). */
export function seatToMove(cp: ReturnType<typeof unpackCheckpoint>): number {
  const n = cp.order.length;
  for (let k = 0; k < n; k++) { const seat = cp.order[(cp.cursor + k) % n]; if (!cp.players[seat].out) return seat; }
  return cp.order[cp.cursor % n];
}

/** Whose turn it is now: the seat of the open question, else of the computer move that is due. */
export function currentSeat(room: RoomRecord): number | null {
  if (room.pending) return room.pending.seat;
  if (room.pendingBotStep && room.checkpoint) return seatToMove(unpackCheckpoint(room.checkpoint));
  return null;
}

/** The game_state message for one player: everything public, plus their own open question. */
export function gameStateMessageFor(room: RoomRecord, playerId: number, events: GameEvent[], lines: string[], withHistory = false): ServerMessage | null {
  if (!room.checkpoint) return null;
  const pt = room.pending;
  const isMine = !!pt && pt.seat === playerId;
  const pausedUntil = pt?.pausedUntil && pt.pausedUntil > Date.now() ? pt.pausedUntil : null;
  const question: QuestionInfo | null = pt && isMine
    ? { kind: pt.kind, turnSeq: pt.turnSeq, maxCards: pt.maxCards, shortfall: pt.shortfall, deadline: pt.dueAt, seconds: pt.seconds, pausedUntil, pausesLeft: Math.max(0, PAUSES_PER_GAME - (room.pausesUsed?.[playerId] ?? 0)) }
    : null;
  const target = pt ? room.players[pt.seat] : null;
  const waiting: WaitingInfo | null = pt && target
    ? { playerId: pt.seat, deadline: pt.dueAt, pausedUntil, nudgeAvailableAt: !target.isBot && target.connected && !pt.nudged ? pt.startedAt + nudgeDelayMs(pt.seconds) : null }
    : null;
  return {
    type: "game_state", players: seatStates(room), currentId: currentSeat(room), yourId: playerId, question, waiting,
    nextDueAt: pt ? pt.dueAt : room.pendingBotStep ? room.pendingBotStep.dueAt : null,
    serverNow: Date.now(), turnTimerSeconds: room.turnTimerSeconds, events, lines, ...(withHistory ? { history: room.history } : {}),
  };
}
