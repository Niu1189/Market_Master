// Messages between the page and the server (decision B1: the page sends choices, never dice or prices). One copy, used by both sides.
import { Asset } from "./data.js";
import { GameEvent } from "./game.js";

export type Level = "easy" | "medium" | "hard";
/** Turn timer choices in seconds: Quick, Normal (default), Extended, Relaxed. */
export const TURN_TIMER_OPTIONS = [30, 50, 75, 180] as const;
export const DEFAULT_TURN_TIMER_SECONDS = 50;
export const EXTENDED_TURN_TIMER_SECONDS = 75;
export const RELAXED_TURN_TIMER_SECONDS = 180;
/** The dice roll alone gets 15 seconds (as in Marathon Runner), whatever the host picked. */
export const ROLL_TIMER_SECONDS = 15;
export const DEFAULT_PLAYER_COUNT = 3;
export const NAME_MAX_LENGTH = 20;

export type ClientMessage =
  | { type: "create_room"; name?: string; turnTimerSeconds?: number }
  | { type: "view_room"; roomCode: string }
  | { type: "join_room"; roomCode: string; name: string }
  | { type: "rejoin"; roomCode: string; sessionToken: string }
  | { type: "set_my_name"; name: string }
  | { type: "update_settings"; turnTimerSeconds?: number; playerCount?: number }
  | { type: "add_bot"; level: Level; name?: string }
  | { type: "change_bot_level"; targetPlayerId: number; level: Level }
  | { type: "rename_player"; targetPlayerId: number; name: string }
  | { type: "remove_player"; targetPlayerId: number }
  | { type: "start_game" }
  /** Answer to the open question: [] or card positions to sell (roll), asset names to buy (invest), one card position (sell to pay). */
  | { type: "answer"; turnSeq: number; value: unknown }
  | { type: "pause_turn" }
  | { type: "nudge" }
  | { type: "report_overdue" }
  | { type: "play_again" }
  | { type: "back_to_lobby" };

export interface PublicPlayerInfo { id: number; name: string; connected: boolean; isBot: boolean; level?: Level }
export interface SeatState { id: number; name: string; cash: number; pos: number; cards: Asset[]; netWorth: number; out: boolean; skip: boolean; isBot: boolean; level?: Level; connected: boolean }
export interface QuestionInfo {
  kind: "presell" | "buy" | "pickSale";
  turnSeq: number;
  maxCards?: number;
  shortfall?: number;
  /** Epoch ms the question times out (moves later when paused). */
  deadline: number;
  /** Full length of the question's clock in seconds, for the countdown bar. */
  seconds: number;
  pausedUntil: number | null;
  pausesLeft: number;
}
export interface WaitingInfo { playerId: number; deadline: number; pausedUntil: number | null; nudgeAvailableAt: number | null }
export interface Standing { id: number; name: string; cash: number; cardCount: number; netWorth: number; out: boolean }

export type ServerMessage =
  | { type: "joined"; sessionToken: string; playerId: number; roomCode: string }
  | { type: "error"; message: string }
  | { type: "room_update"; roomCode: string; hostId: number; players: PublicPlayerInfo[]; status: "lobby" | "in_progress" | "ended"; turnTimerSeconds: number }
  | {
      type: "game_state";
      players: SeatState[];
      currentId: number | null;
      yourId: number;
      /** Only for the player whose turn it is. */
      question: QuestionInfo | null;
      /** Everyone sees who is being waited for and until when. */
      waiting: WaitingInfo | null;
      /** When the next automatic thing is due (a time-out or a computer move), so the page can report it if it does not happen. */
      nextDueAt: number | null;
      serverNow: number;
      turnTimerSeconds: number;
      /** What just happened, for the board to animate, and its history lines. */
      events: GameEvent[];
      lines: string[];
      /** The whole stored history (newest last); sent when joining or rejoining. */
      history?: string[];
    }
  | { type: "game_over"; winners: number[]; shared: boolean; finisher: number | null; standings: Standing[]; history: string[] }
  | { type: "room_closed"; message: string }
  | { type: "game_abandoned"; message: string }
  | { type: "notice"; message: string }
  /** Sent only to the player whose turn it is. */
  | { type: "nudged"; fromName: string };
