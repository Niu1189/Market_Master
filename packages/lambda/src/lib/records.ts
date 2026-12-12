import type { Asset, Chance, Checkpoint } from "core/index.js";
import type { Level } from "core/protocol.js";

export interface StoredPlayer {
  id: number;
  name: string;
  sessionToken: string;
  connectionId: string | null;
  connected: boolean;
  isBot: boolean;
  level?: Level;
}

/** The one question a human is being asked (roll, invest, sell to pay), so an answer can be checked and a late timer recognised. */
export interface PendingQuestion {
  kind: "presell" | "buy" | "pickSale";
  seat: number;
  maxCards?: number;
  shortfall?: number;
  turnSeq: number;
  /** Epoch ms the question times out. Moves later when the player pauses; also the timer message's stamp. */
  dueAt: number;
  /** Full length of its clock in seconds (for the countdown bar). */
  seconds: number;
  startedAt: number;
  pausedUntil: number | null;
  nudged: boolean;
}

/** A computer player's move is due: one delayed timer message plays it. */
export interface PendingBotStep { turnSeq: number; dueAt: number }

/** The checkpoint with the Chance deck packed into short codes, to keep the saved room small. */
export type StoredCheckpoint = Omit<Checkpoint, "deck"> & { deck: string[] };

export interface RoomRecord {
  roomCode: string;
  /** Bumped on every save; a save only succeeds if nobody else saved in between (see lib/roomStore.ts). */
  version: number;
  hostId: number;
  turnTimerSeconds: number;
  status: "lobby" | "in_progress" | "ended" | "closed";
  nextPlayerId: number;
  nextBotNumber: number;
  players: StoredPlayer[];
  /** Game state at the start of the current turn (decision B3). Holds the random state: never sent to players. */
  checkpoint: StoredCheckpoint | null;
  /** Answers given so far during the current turn. */
  answers: unknown[];
  /** How many of the current turn's events have already been sent to players. */
  sentEvents: number;
  /** Last lines of the game history (capped). */
  history: string[];
  pending: PendingQuestion | null;
  pendingBotStep: PendingBotStep | null;
  turnSeq: number;
  /** Pauses each player has used this game, keyed by player id. */
  pausesUsed: Record<number, number>;
  /** The step count carried by the timer message currently pending (used when a player reports it overdue). */
  pendingTimerSteps: number;
  /** Epoch seconds: DynamoDB time-to-live, refreshed on every save, so abandoned rooms clean themselves up. */
  ttl: number;
}

export interface ConnectionRecord { connectionId: string; roomCode: string; playerId: number; ttl: number }

export const ROOM_TTL_SECONDS = 6 * 60 * 60; // 6 hours after the last save
/** A room nobody has started expires sooner. */
export const LOBBY_TTL_SECONDS = 30 * 60;
export const CONNECTION_TTL_SECONDS = 6 * 60 * 60;
export const HISTORY_CAP = 100;
export function freshTtl(seconds: number): number { return Math.floor(Date.now() / 1000) + seconds; }

const KIND_CODE = { cash: "c", skip: "s", charity: "h" } as const;
const CODE_KIND: Record<string, Chance["kind"]> = { c: "cash", s: "skip", h: "charity" };
export function packCheckpoint(cp: Checkpoint): StoredCheckpoint {
  return { ...cp, deck: cp.deck.map((c) => `${KIND_CODE[c.kind]}${c.amt}`) };
}
export function unpackCheckpoint(s: StoredCheckpoint): Checkpoint {
  return { ...s, deck: s.deck.map((x) => ({ kind: CODE_KIND[x[0]], amt: Number(x.slice(1)) })) };
}
export type { Asset };
