import { Game, GameEvent, Human, Policy, describeEvent, makeBot, makeRng, resumeTurn, startGame, worth, PRICE } from "core/index.js";
import { ROLL_TIMER_SECONDS } from "core/protocol.js";
import type { Standing, ServerMessage } from "core/protocol.js";
import { randomInt } from "node:crypto";
import { RoomRecord, HISTORY_CAP, packCheckpoint, unpackCheckpoint } from "./records.js";
import { saveRoom, loadRoom } from "./roomStore.js";
import { Deps, TimerMessage, broadcastToRoom } from "./deps.js";
import { gameStateMessageFor, seatToMove } from "./view.js";

/** A computer player moves this long after the previous move was shown, so moves can be followed. */
export const BOT_MOVE_DELAY_MS = 3000;
/**
 * Our own brake on games that keep going with nobody playing. Each timer message (computer move, time-out) counts one step;
 * any real human action starts the count again. The step that would be number MAX_TIMER_STEPS + 1 is never sent: the game is
 * closed as abandoned instead. (AWS's own recursive-loop detection would cut the chain after ~16 steps, so it is switched off
 * for the timer function only.)
 */
export const MAX_TIMER_STEPS = 50;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type TimerBody = DistributiveOmit<TimerMessage, "timerSteps">;

function wouldExceedStepLimit(timerSteps: number): boolean { return timerSteps + 1 > MAX_TIMER_STEPS; }

/** Best effort: if sending fails a human can still act, and players' overdue reports cover it; the state is already saved. */
async function sendTimer(deps: Deps, message: TimerBody, delayMs: number, timerSteps: number): Promise<void> {
  try { await deps.sendTimer({ ...message, timerSteps: timerSteps + 1 } as TimerMessage, delayMs); }
  catch (err) { console.error("[sendTimer] failed - proceeding without this timer", { message, error: err }); }
}

/** The seats' brains, in seat order. Humans only mark the seat; the engine then asks the page. */
export function policiesFor(room: RoomRecord): Policy[] {
  return room.players.map((p) => (p.isBot ? makeBot(p.level ?? "medium") : new Human()));
}

/** Makes a fresh game for the room's seats (ids must already be 0..N-1) and starts it. */
export async function startNewGame(deps: Deps, room: RoomRecord): Promise<void> {
  const game = startGame(policiesFor(room), makeRng(randomInt(2 ** 32)), { botRng: makeRng(randomInt(2 ** 32)) });
  room.status = "in_progress";
  room.checkpoint = packCheckpoint(game.checkpoint());
  room.answers = []; room.sentEvents = 0; room.history = []; room.pending = null; room.pendingBotStep = null; room.pausesUsed = {};
  await advance(deps, room, 0, ["The game begins."], true);
}

export async function abandonGame(deps: Deps, room: RoomRecord, timerSteps: number): Promise<void> {
  room.status = "ended"; room.pending = null; room.pendingBotStep = null;
  await saveRoom(deps, room);
  console.log(JSON.stringify({ event: "game_abandoned", roomCode: room.roomCode, timerSteps }));
  await broadcastToRoom(deps, room, { type: "game_abandoned", message: "This game was closed because nobody has played for a while." });
}

export async function broadcastState(deps: Deps, room: RoomRecord, events: GameEvent[], lines: string[]): Promise<void> {
  await Promise.all(room.players.filter((p) => p.connected && p.connectionId).map((p) => {
    const m = gameStateMessageFor(room, p.id, events, lines);
    return m ? deps.postToConnection(p.connectionId as string, m) : Promise.resolve();
  }));
}

/** Sends the whole picture (with history) to one player: on joining or rejoining. */
export async function sendFullState(deps: Deps, room: RoomRecord, playerId: number, connectionId: string): Promise<void> {
  const m = gameStateMessageFor(room, playerId, [], [], true);
  if (m) await deps.postToConnection(connectionId, m);
  if (room.status === "ended" && room.checkpoint) await deps.postToConnection(connectionId, gameOverMessage(room));
}

function standings(room: RoomRecord): Standing[] {
  const cp = unpackCheckpoint(room.checkpoint!);
  return cp.players.map((g) => ({ id: g.seat, name: room.players[g.seat].name, cash: g.cash, cardCount: g.cards.length, netWorth: g.out ? 0 : g.cash + PRICE * g.cards.length, out: g.out }))
    .sort((a, b) => (a.out === b.out ? b.netWorth - a.netWorth : a.out ? 1 : -1));
}

function gameOverMessage(room: RoomRecord): ServerMessage {
  const g = new Game(policiesFor(room), makeRng(1), { restore: unpackCheckpoint(room.checkpoint!) });
  const r = g.result();
  return { type: "game_over", winners: r.winners, shared: r.shared, finisher: r.finisher, standings: standings(room), history: room.history };
}

/**
 * Runs the game from the saved turn-start checkpoint with the answers so far, up to the next point that needs waiting for:
 *  - a human's question: save it, tell everyone, queue its time-out;
 *  - a computer player's turn: queue ONE delayed message (BOT_MOVE_DELAY_MS) that plays it in its own short invocation;
 *  - the end of the game: save and tell everyone.
 * `timerSteps` is the step count of the timer message being handled (0 for a human action); see MAX_TIMER_STEPS.
 */
export async function advance(deps: Deps, room: RoomRecord, timerSteps: number, extraLines: string[] = [], deferFirstBot = false): Promise<void> {
  room.pending = null; room.pendingBotStep = null;
  const names = room.players.map((p) => p.name);
  const events: GameEvent[] = [];
  const lines: string[] = [...extraLines];
  const flush = () => { room.history = [...room.history, ...lines].slice(-HISTORY_CAP); };

  const queueBot = async (): Promise<void> => {
    if (wouldExceedStepLimit(timerSteps)) { flush(); await abandonGame(deps, room, timerSteps); return; }
    const turnSeq = ++room.turnSeq, dueAt = Date.now() + BOT_MOVE_DELAY_MS;
    room.pendingBotStep = { turnSeq, dueAt }; room.pendingTimerSteps = timerSteps + 1;
    flush(); await saveRoom(deps, room); await broadcastState(deps, room, events, lines);
    await sendTimer(deps, { kind: "botStep", roomCode: room.roomCode, turnSeq, dueAt }, BOT_MOVE_DELAY_MS, timerSteps);
  };

  for (let guard = 0; guard < 400; guard++) {
    // A new game whose first player is a computer player: its move waits like every other computer move.
    if (guard === 0 && deferFirstBot && room.players[seatToMove(unpackCheckpoint(room.checkpoint!))].isBot) { await queueBot(); return; }
    const st = resumeTurn(unpackCheckpoint(room.checkpoint!), policiesFor(room), room.answers);
    const fresh = st.events.slice(room.sentEvents);
    events.push(...fresh); lines.push(...fresh.map((e) => describeEvent(e, names))); room.sentEvents = st.events.length;

    if (!st.done) {
      const p = st.prompt!;
      if (wouldExceedStepLimit(timerSteps)) { flush(); await abandonGame(deps, room, timerSteps); return; }
      const seconds = p.kind === "presell" ? ROLL_TIMER_SECONDS : room.turnTimerSeconds;
      const now = Date.now(), turnSeq = ++room.turnSeq, dueAt = now + seconds * 1000;
      room.pending = { kind: p.kind, seat: p.seat, maxCards: p.kind === "buy" ? p.maxCards : undefined, shortfall: p.kind === "pickSale" ? p.shortfall : undefined, turnSeq, dueAt, seconds, startedAt: now, pausedUntil: null, nudged: false };
      room.pendingTimerSteps = timerSteps + 1;
      flush(); await saveRoom(deps, room); await broadcastState(deps, room, events, lines);
      await sendTimer(deps, { kind: "turnTimeout", roomCode: room.roomCode, playerId: p.seat, turnSeq, stamp: dueAt, dueAt }, seconds * 1000, timerSteps);
      return;
    }

    room.checkpoint = packCheckpoint(st.game.checkpoint()); room.answers = []; room.sentEvents = 0;
    // Computer players never play on alone: once every person is out of the game, it ends.
    const noPersonLeft = !room.players.some((p, i) => !p.isBot && !st.game.checkpoint().players[i].out);
    if (st.game.over || noPersonLeft) {
      room.status = "ended";
      flush(); await saveRoom(deps, room);
      await broadcastState(deps, room, events, lines);
      await broadcastToRoom(deps, room, gameOverMessage(room));
      return;
    }
    const next = st.game.current();
    if (room.players[next.seat].isBot) { await queueBot(); return; }
    // A human is next: loop to open their first question (or run through a skipped turn).
  }
  throw new Error("advance did not settle");
}

/** A queued computer-move message arrived: plays it if the game is still waiting for exactly this step; a late or repeated one does nothing. */
export async function handleBotStep(deps: Deps, roomCode: string, turnSeq: number, timerSteps: number): Promise<"played" | "stale"> {
  const room = await loadRoom(deps, roomCode);
  if (!room || room.status !== "in_progress" || !room.checkpoint || room.pendingBotStep?.turnSeq !== turnSeq) {
    console.log("[handleBotStep] ignored (stale or duplicate)", { roomCode, turnSeq });
    return "stale";
  }
  await advance(deps, room, timerSteps);
  return "played";
}

export { worth };
