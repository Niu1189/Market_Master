import { randomUUID } from "node:crypto";
import { PLAYERS_MAX, PLAYERS_MIN, autoAnswer, checkAnswer, resumeTurn } from "core/index.js";
import {
  ClientMessage, DEFAULT_PLAYER_COUNT, DEFAULT_TURN_TIMER_SECONDS, EXTENDED_TURN_TIMER_SECONDS, Level, NAME_MAX_LENGTH, RELAXED_TURN_TIMER_SECONDS, TURN_TIMER_OPTIONS,
} from "core/protocol.js";
import { CONNECTION_TTL_SECONDS, ROOM_TTL_SECONDS, RoomRecord, StoredPlayer, freshTtl, unpackCheckpoint } from "../lib/records.js";
import { Deps, TimerMessage, broadcastToRoom } from "../lib/deps.js";
import { ConflictError, loadRoom, saveRoom } from "../lib/roomStore.js";
import { PAUSES_PER_GAME, PAUSE_MS, nudgeDelayMs, roomUpdateMessage } from "../lib/view.js";
import { advance, broadcastState, handleBotStep, policiesFor, sendFullState, startNewGame } from "../lib/gameFlow.js";
import { generateRoomCode } from "../lib/roomCode.js";

import { HandledError } from "../lib/errors.js";
import { Limit, ReqContext, takeLimit } from "../lib/limits.js";
export { HandledError };

const LEVELS: Level[] = ["easy", "medium", "hard"];

function cleanName(raw: unknown): string { return typeof raw === "string" ? raw.trim().slice(0, NAME_MAX_LENGTH) : ""; }
function checkLevel(level: unknown): Level {
  if (!LEVELS.includes(level as Level)) throw new HandledError("Unknown computer player level.");
  return level as Level;
}
function checkTimer(seconds: unknown): number {
  if (!(TURN_TIMER_OPTIONS as readonly number[]).includes(seconds as number)) throw new HandledError("Unknown turn timer setting.");
  return seconds as number;
}

async function needRoom(deps: Deps, connectionId: string): Promise<{ room: RoomRecord; me: StoredPlayer }> {
  const conn = await deps.getConnection(connectionId);
  if (!conn) throw new HandledError("Not in a room.");
  const room = await loadRoom(deps, conn.roomCode);
  if (!room || room.status === "closed") throw new HandledError("Room not found.");
  const me = room.players.find((p) => p.id === conn.playerId);
  if (!me) throw new HandledError("Player not found.");
  return { room, me };
}
function needHost(room: RoomRecord, me: StoredPlayer, what: string): void {
  if (me.id !== room.hostId) throw new HandledError(`Only the host can ${what}.`);
}
function broadcastRoom(deps: Deps, room: RoomRecord): Promise<void> { return broadcastToRoom(deps, room, roomUpdateMessage(room)); }

async function generateUniqueRoomCode(deps: Deps): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = generateRoomCode();
    if (!(await loadRoom(deps, code))) return code;
  }
  throw new HandledError("Could not allocate a room code, please try again.");
}

function newHuman(id: number, name: string, connectionId: string): StoredPlayer {
  return { id, name, sessionToken: randomUUID(), connectionId, connected: true, isBot: false };
}
function newBot(room: RoomRecord, id: number, level: Level, name?: string): StoredPlayer {
  return { id, name: cleanName(name) || `Bot ${room.nextBotNumber++}`, sessionToken: randomUUID(), connectionId: null, connected: true, isBot: true, level };
}

/** Someone opens the site without a room link: a room is made at once, so the lobby with its invite code is the first screen. */
export async function handleCreateRoom(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "create_room" }>): Promise<void> {
  const turnTimerSeconds = msg.turnTimerSeconds === undefined ? DEFAULT_TURN_TIMER_SECONDS : checkTimer(msg.turnTimerSeconds);
  const roomCode = await generateUniqueRoomCode(deps);
  const host = newHuman(0, cleanName(msg.name), connectionId);
  const room: RoomRecord = {
    roomCode, version: 0, hostId: 0, turnTimerSeconds, status: "lobby", nextPlayerId: 1, nextBotNumber: 1, players: [host],
    checkpoint: null, answers: [], sentEvents: 0, history: [], pending: null, pendingBotStep: null, turnSeq: 0, pausesUsed: {}, pendingTimerSteps: 0,
    ttl: freshTtl(ROOM_TTL_SECONDS),
  };
  // A new room is ready to start with one click: the host plus computer players up to the default seat count.
  while (room.players.length < DEFAULT_PLAYER_COUNT) room.players.push(newBot(room, room.nextPlayerId++, "medium"));
  await saveRoom(deps, room);
  await deps.putConnection({ connectionId, roomCode, playerId: 0, ttl: freshTtl(CONNECTION_TTL_SECONDS) });
  await deps.postToConnection(connectionId, { type: "joined", sessionToken: host.sessionToken, playerId: 0, roomCode });
  await deps.postToConnection(connectionId, roomUpdateMessage(room));
}

/** Someone opened an invite link: show them the lobby before they join (a one-off snapshot). */
export async function handleViewRoom(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "view_room" }>): Promise<void> {
  const room = await loadRoom(deps, String(msg.roomCode ?? "").toUpperCase());
  if (!room || room.status === "closed") throw new HandledError("Room not found.");
  await deps.postToConnection(connectionId, roomUpdateMessage(room));
}

export async function handleSetMyName(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "set_my_name" }>): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  if (room.status !== "lobby") throw new HandledError("Names can only be changed before the game starts.");
  const name = cleanName(msg.name);
  if (!name) throw new HandledError("Name can't be empty.");
  me.name = name;
  await saveRoom(deps, room);
  await broadcastRoom(deps, room);
}

/** The host picks how many seats the game has. Seats nobody takes are played by computer players. */
function setPlayerCount(room: RoomRecord, count: unknown): void {
  if (!Number.isInteger(count) || (count as number) < PLAYERS_MIN || (count as number) > PLAYERS_MAX) throw new HandledError(`Players must be ${PLAYERS_MIN} to ${PLAYERS_MAX}.`);
  const n = count as number;
  const humans = room.players.filter((p) => !p.isBot).length;
  if (n < humans) throw new HandledError(`${humans} people are already in the room. Remove someone first.`);
  while (room.players.length < n) room.players.push(newBot(room, room.nextPlayerId++, "medium"));
  while (room.players.length > n) {
    const i = room.players.map((p) => p.isBot).lastIndexOf(true);
    room.players.splice(i, 1);
  }
}

export async function handleUpdateSettings(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "update_settings" }>): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  needHost(room, me, "change the settings");
  if (room.status !== "lobby") throw new HandledError("Settings can only be changed before the game starts.");
  if (msg.turnTimerSeconds !== undefined) room.turnTimerSeconds = checkTimer(msg.turnTimerSeconds);
  if (msg.playerCount !== undefined) setPlayerCount(room, msg.playerCount);
  await saveRoom(deps, room);
  await broadcastRoom(deps, room);
}

export async function handleJoinRoom(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "join_room" }>): Promise<void> {
  const room = await loadRoom(deps, String(msg.roomCode ?? "").toUpperCase());
  if (!room || room.status === "closed") throw new HandledError("Room not found.");
  if (room.status !== "lobby") throw new HandledError("That game has already started.");
  const name = cleanName(msg.name);
  if (!name) throw new HandledError("Name is required.");
  // A friend takes a computer player's seat, so the number of players stays what the host chose.
  const botIndex = room.players.findIndex((x) => x.isBot);
  if (botIndex < 0) throw new HandledError("Every seat is taken. Ask the host to add a seat.");
  const p = newHuman(room.players[botIndex].id, name, connectionId); // same seat, now a person
  room.players[botIndex] = p;
  await saveRoom(deps, room);
  await deps.putConnection({ connectionId, roomCode: room.roomCode, playerId: p.id, ttl: freshTtl(CONNECTION_TTL_SECONDS) });
  await deps.postToConnection(connectionId, { type: "joined", sessionToken: p.sessionToken, playerId: p.id, roomCode: room.roomCode });
  await broadcastRoom(deps, room);
}

export async function handleRejoin(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "rejoin" }>): Promise<void> {
  const room = await loadRoom(deps, String(msg.roomCode ?? "").toUpperCase());
  if (!room) throw new HandledError("Room not found.");
  if (room.status === "closed") throw new HandledError("This room has been closed.");
  const player = room.players.find((p) => !p.isBot && p.sessionToken === msg.sessionToken);
  if (!player) throw new HandledError("Session not recognized.");
  player.connectionId = connectionId; player.connected = true;
  await saveRoom(deps, room);
  await deps.putConnection({ connectionId, roomCode: room.roomCode, playerId: player.id, ttl: freshTtl(CONNECTION_TTL_SECONDS) });
  await deps.postToConnection(connectionId, { type: "joined", sessionToken: player.sessionToken, playerId: player.id, roomCode: room.roomCode });
  await broadcastRoom(deps, room);
  if (room.status === "in_progress") await broadcastState(deps, room, [], []); // the away tag goes for everyone
  if (room.status !== "lobby") await sendFullState(deps, room, player.id, connectionId); // last, so the rejoiner's copy carries the history
}

export async function handleAddBot(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "add_bot" }>): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  needHost(room, me, "add a computer player");
  if (room.status !== "lobby") throw new HandledError("Computer players can only be added before the game starts.");
  if (room.players.length >= PLAYERS_MAX) throw new HandledError(`Room is full (${PLAYERS_MAX} players max).`);
  room.players.push(newBot(room, room.nextPlayerId++, checkLevel(msg.level), msg.name));
  await saveRoom(deps, room);
  await broadcastRoom(deps, room);
}

function botTarget(room: RoomRecord, id: number): StoredPlayer {
  const t = room.players.find((p) => p.id === id);
  if (!t) throw new HandledError("Player not found.");
  if (!t.isBot) throw new HandledError("That player is not a computer player.");
  return t;
}

export async function handleChangeBotLevel(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "change_bot_level" }>): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  needHost(room, me, "change a computer player's level");
  if (room.status !== "lobby") throw new HandledError("Levels can only be changed before the game starts.");
  botTarget(room, msg.targetPlayerId).level = checkLevel(msg.level);
  await saveRoom(deps, room);
  await broadcastRoom(deps, room);
}

export async function handleRenamePlayer(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "rename_player" }>): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  needHost(room, me, "rename a computer player");
  if (room.status !== "lobby") throw new HandledError("Names can only be changed before the game starts.");
  const name = cleanName(msg.name);
  if (!name) throw new HandledError("Name can't be empty.");
  botTarget(room, msg.targetPlayerId).name = name;
  await saveRoom(deps, room);
  await broadcastRoom(deps, room);
}

/** Lobby only: the host takes someone (or a computer player) out of the room. */
export async function handleRemovePlayer(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "remove_player" }>): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  needHost(room, me, "remove a player");
  if (room.status !== "lobby") throw new HandledError("Players can only be removed before the game starts.");
  const t = room.players.find((p) => p.id === msg.targetPlayerId);
  if (!t) throw new HandledError("Player not found.");
  if (t.id === room.hostId) throw new HandledError("The host cannot be removed.");
  if (t.isBot) {
    if (room.players.length <= PLAYERS_MIN) throw new HandledError(`A game needs at least ${PLAYERS_MIN} players.`);
    room.players = room.players.filter((p) => p.id !== t.id);
  } else {
    room.players = room.players.map((p) => p.id === t.id ? newBot(room, t.id, "medium") : p); // the seat stays, played by the computer
  }
  await saveRoom(deps, room);
  if (!t.isBot && t.connectionId) {
    await deps.postToConnection(t.connectionId, { type: "room_closed", message: "The host removed you from this room." });
    await deps.deleteConnection(t.connectionId);
  }
  await broadcastRoom(deps, room);
}

export async function handleStartGame(deps: Deps, connectionId: string, ctx: ReqContext = {}): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  needHost(room, me, "start the game");
  if (room.status !== "lobby") throw new HandledError("The game has already started.");
  if (room.players.length < PLAYERS_MIN || room.players.length > PLAYERS_MAX) throw new HandledError(`Need ${PLAYERS_MIN}-${PLAYERS_MAX} players to start.`);
  if (room.players.some((p) => !p.name.trim())) throw new HandledError("Everyone needs a name before the game starts.");
  if (room.players.some((p) => !p.isBot && !p.connected)) throw new HandledError("Someone has left the room - remove them first.");
  if (room.players.some((p) => p.isBot)) await takeLimit(deps, Limit.botGames, ctx);

  // Seat numbers are the game's player ids: renumber 0..N-1 (lobby removals leave gaps) and keep the connection records in step.
  const ordered = [...room.players].sort((a, b) => a.id - b.id);
  const newHostId = ordered.findIndex((p) => p.id === room.hostId);
  await Promise.all(ordered.map((p, i) => {
    const needsUpdate = p.id !== i && p.connectionId;
    p.id = i;
    return needsUpdate ? deps.putConnection({ connectionId: p.connectionId as string, roomCode: room.roomCode, playerId: i, ttl: freshTtl(CONNECTION_TTL_SECONDS) }) : Promise.resolve();
  }));
  room.players = ordered; room.hostId = newHostId; room.nextPlayerId = ordered.length;
  await startNewGame(deps, room);
  await broadcastRoom(deps, room);
}

/** Everyone's page sends the answer to the open question; only the seat being asked may, and only while that same question is open. */
export async function handleAnswer(deps: Deps, connectionId: string, msg: Extract<ClientMessage, { type: "answer" }>): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  const pt = room.pending;
  if (room.status !== "in_progress" || !room.checkpoint || !pt) throw new HandledError("No move is expected right now.");
  if (pt.seat !== me.id) throw new HandledError("It is not your turn.");
  if (msg.turnSeq !== pt.turnSeq) throw new HandledError("That question is no longer open.");
  const st = resumeTurn(unpackCheckpoint(room.checkpoint), policiesFor(room), room.answers);
  if (st.done || !st.prompt || st.prompt.kind !== pt.kind || st.prompt.seat !== pt.seat) throw new HandledError("That question is no longer open.");
  const checked = checkAnswer(st.prompt, msg.value, st.game);
  if (!checked.ok) throw new HandledError(checked.error);
  room.answers = [...room.answers, checked.answer];
  await advance(deps, room, 0);
}

const MAX_EARLY_WAIT_MS = 1500;

/** Entry point for every message on the timer queue. Each kind checks it still matches the game, so late or repeated ones do nothing. */
export async function handleTimerMessage(deps: Deps, msg: TimerMessage): Promise<void> {
  const early = msg.dueAt - Date.now();
  if (early > MAX_EARLY_WAIT_MS) { await deps.sendTimer(msg, early); return; }
  if (early > 0) await new Promise((r) => setTimeout(r, early));
  try {
    if (msg.kind === "botStep") await handleBotStep(deps, msg.roomCode, msg.turnSeq, msg.timerSteps);
    else await handleTurnTimeout(deps, msg.roomCode, msg.playerId, msg.turnSeq, msg.timerSteps, msg.stamp);
  } catch (err) {
    if (err instanceof ConflictError) { console.log("[timer] superseded", { msg }); return; }
    throw err;
  }
}

/** A human's clock ran out: play for them (decision B5) and carry on. */
export async function handleTurnTimeout(deps: Deps, roomCode: string, playerId: number, turnSeq: number, timerSteps = 1, stamp?: number): Promise<void> {
  const room = await loadRoom(deps, roomCode);
  const pt = room?.pending;
  if (!room || room.status !== "in_progress" || !room.checkpoint || !pt) { console.log("[handleTurnTimeout] no-op: nothing pending", { roomCode, turnSeq }); return; }
  if (pt.seat !== playerId || pt.turnSeq !== turnSeq) { console.log("[handleTurnTimeout] no-op: stale", { roomCode, turnSeq }); return; }
  if (stamp !== undefined && pt.dueAt !== stamp) { console.log("[handleTurnTimeout] no-op: paused since", { roomCode, stamp }); return; }
  const st = resumeTurn(unpackCheckpoint(room.checkpoint), policiesFor(room), room.answers);
  // The turn this timer was for is already settled (nothing left to ask): move the game on rather than leave it waiting.
  if (st.done || !st.prompt) { await advance(deps, room, timerSteps); return; }
  room.answers = [...room.answers, autoAnswer(st.prompt, st.game)];
  const who = room.players[playerId];
  let notice: string | null = null;
  // Relaxed (3 min) is for friendly games; once someone runs it out, the rest of the game uses Extended.
  if (room.turnTimerSeconds === RELAXED_TURN_TIMER_SECONDS && !who.isBot) {
    room.turnTimerSeconds = EXTENDED_TURN_TIMER_SECONDS;
    notice = `${who.name} ran out of time - the turn timer is now Extended (${EXTENDED_TURN_TIMER_SECONDS} s) for the rest of this game.`;
  }
  await advance(deps, room, timerSteps, [`${who.name} ran out of time - played automatically.`]);
  if (notice) { await broadcastToRoom(deps, room, { type: "notice", message: notice }); await broadcastRoom(deps, room); }
}

/** A page says something is overdue; the timer message is the main mechanism, this is the backstop if it was lost or late. */
export async function handleReportOverdue(deps: Deps, connectionId: string): Promise<void> {
  const conn = await deps.getConnection(connectionId);
  if (!conn) return;
  const room = await loadRoom(deps, conn.roomCode);
  if (!room || room.status !== "in_progress") return;
  const now = Date.now(), steps = room.pendingTimerSteps || 1;
  try {
    if (room.pending && room.pending.dueAt <= now) await handleTurnTimeout(deps, room.roomCode, room.pending.seat, room.pending.turnSeq, steps, room.pending.dueAt);
    else if (room.pendingBotStep && room.pendingBotStep.dueAt <= now) await handleBotStep(deps, room.roomCode, room.pendingBotStep.turnSeq, steps);
  } catch (err) { if (err instanceof ConflictError) return; throw err; }
}

/** The player being asked freezes their clock for 3 minutes (twice a game). */
export async function handlePauseTurn(deps: Deps, connectionId: string): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  const pt = room.pending;
  if (room.status !== "in_progress" || !pt) throw new HandledError("No turn to pause right now.");
  if (pt.seat !== me.id) throw new HandledError("You can only pause on your own turn.");
  const now = Date.now();
  if (pt.pausedUntil && pt.pausedUntil > now) throw new HandledError("Your clock is already paused.");
  const used = room.pausesUsed?.[me.id] ?? 0;
  if (used >= PAUSES_PER_GAME) throw new HandledError("You've used both pauses for this game.");
  room.pausesUsed = { ...(room.pausesUsed ?? {}), [me.id]: used + 1 };
  pt.dueAt += PAUSE_MS; pt.pausedUntil = now + PAUSE_MS;
  room.pendingTimerSteps = 1;
  await saveRoom(deps, room);
  await broadcastState(deps, room, [], [`${me.name} paused their clock for 3 minutes.`]);
  try { await deps.sendTimer({ kind: "turnTimeout", roomCode: room.roomCode, playerId: me.id, turnSeq: pt.turnSeq, stamp: pt.dueAt, dueAt: pt.dueAt, timerSteps: 1 }, pt.dueAt - now); }
  catch (err) { console.error("[pause] could not queue the new timeout; overdue reports will cover it", err); }
}

/** Another human nudges the player being asked (once per question, after a short wait). */
export async function handleNudge(deps: Deps, connectionId: string): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  const pt = room.pending;
  if (room.status !== "in_progress" || !pt) throw new HandledError("Nobody to nudge right now.");
  const target = room.players[pt.seat];
  if (target.isBot || me.isBot) throw new HandledError("Nobody to nudge right now.");
  if (target.id === me.id) throw new HandledError("It's your own turn.");
  if (!target.connected) throw new HandledError(`${target.name} is away.`);
  if (pt.nudged) throw new HandledError(`${target.name} has already been nudged this turn.`);
  if (Date.now() - pt.startedAt < nudgeDelayMs(pt.seconds)) throw new HandledError("Give them a moment first.");
  pt.nudged = true;
  await saveRoom(deps, room);
  if (target.connected && target.connectionId) await deps.postToConnection(target.connectionId, { type: "nudged", fromName: me.name });
  await broadcastToRoom(deps, room, { type: "notice", message: `${me.name} nudged ${target.name}.` });
}

export async function handlePlayAgain(deps: Deps, connectionId: string, ctx: ReqContext = {}): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  needHost(room, me, "start another game");
  if (room.status !== "ended") throw new HandledError("The game is not over yet.");
  if (room.players.some((p) => p.isBot)) await takeLimit(deps, Limit.botGames, ctx);
  room.turnSeq += 1000; // stale timers from the finished game can never match
  await startNewGame(deps, room);
  await broadcastRoom(deps, room);
}

export async function handleBackToLobby(deps: Deps, connectionId: string): Promise<void> {
  const { room, me } = await needRoom(deps, connectionId);
  needHost(room, me, "go back to the lobby");
  if (room.status !== "ended") throw new HandledError("The game is not over yet.");
  room.status = "lobby"; room.checkpoint = null; room.answers = []; room.sentEvents = 0; room.history = []; room.pending = null; room.pendingBotStep = null; room.pausesUsed = {};
  // Whoever left meanwhile is not carried into the next lobby.
  const gone = room.players.filter((p) => !p.isBot && !p.connected);
  room.players = room.players.filter((p) => !gone.includes(p));
  await saveRoom(deps, room);
  await broadcastRoom(deps, room);
}

export async function handleDisconnect(deps: Deps, connectionId: string): Promise<void> {
  const conn = await deps.getConnection(connectionId);
  if (!conn) return;
  const room = await loadRoom(deps, conn.roomCode);
  const player = room?.players.find((p) => p.id === conn.playerId);
  if (room && player && player.connectionId === connectionId) {
    player.connected = false; player.connectionId = null;
    if (room.status === "lobby" && player.id === room.hostId) {
      // Decision: the host leaving before the start closes the room and tells the others (no hand-over).
      room.status = "closed";
      await saveRoom(deps, room);
      await broadcastToRoom(deps, room, { type: "room_closed", message: "The host left, so this room was closed." });
    } else {
      await saveRoom(deps, room);
      await broadcastRoom(deps, room);
      // Everyone's picture changes too: the away tag, and no Nudge for an away player.
      if (room.status === "in_progress") await broadcastState(deps, room, [], []);
    }
  }
  await deps.deleteConnection(connectionId);
}
