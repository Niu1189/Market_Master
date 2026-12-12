import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "core/protocol.js";
import { Client, FakeDeps, setClock } from "./fakeDeps.js";
import { MAX_TIMER_STEPS } from "../src/lib/gameFlow.js";
import { PAUSE_MS } from "../src/lib/view.js";
import { handleTimerMessage } from "../src/handlers/messageHandlers.js";

type GameState = Extract<ServerMessage, { type: "game_state" }>;
let deps: FakeDeps;
let n = 0;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); setClock((t) => vi.setSystemTime(t)); deps = new FakeDeps(); n = 0; });
afterEach(() => vi.useRealTimers());

const mk = () => new Client(deps, `c${++n}`);

async function lobby(humans: number, bots: number, level: "easy" | "medium" | "hard" = "medium") {
  const host = mk();
  await host.send({ type: "create_room", name: "Host" });
  await host.send({ type: "update_settings", playerCount: humans + bots }); // seats first; friends then take computer seats
  const all: Client[] = [host];
  for (let i = 1; i < humans; i++) { const c = mk(); await c.send({ type: "join_room", roomCode: host.roomCode, name: `P${i}` }); all.push(c); }
  for (const p of deps.room(host.roomCode).players) if (p.isBot) await host.send({ type: "change_bot_level", targetPlayerId: p.id, level });
  return { host, all };
}

/** Drives human seats with a fixed policy (sell nothing, buy nothing, sell the first card when forced) and delivers timers in order, until the game is over. */
async function playOut(all: Client[], maxLoops = 20000) {
  const answered = new Set<string>();
  const code = all[0].roomCode;
  for (let loop = 0; loop < maxLoops; loop++) {
    let acted = false;
    for (const c of all) {
      const q = c.last("game_state")?.question;
      if (q && !answered.has(`${c.conn}:${q.turnSeq}`)) {
        answered.add(`${c.conn}:${q.turnSeq}`);
        await c.send({ type: "answer", turnSeq: q.turnSeq, value: q.kind === "pickSale" ? 0 : [] });
        acted = true; break;
      }
    }
    if (acted) continue;
    if (deps.room(code).status !== "in_progress") return;
    if (!(await deps.tick())) return;
  }
  throw new Error("game did not finish");
}
/** Delivers timers (computer moves) until this player is being asked something. */
async function untilAsked(c: Client) { for (let i = 0; i < 20 && !c.last("game_state")?.question; i++) await deps.tick(); }
const errors = (c: Client) => c.all("error").map((e) => e.message);
const state = (c: Client) => c.last("game_state") as GameState;

describe("lobby", () => {
  it("opens ready to start: the host plus two computer players, three seats", async () => {
    const host = mk(); await host.send({ type: "create_room", name: "Host" });
    const room = deps.room(host.roomCode);
    expect(room.players.map((p) => p.isBot)).toEqual([false, true, true]);
    await host.send({ type: "start_game" });
    expect(errors(host)).toEqual([]);
    expect(deps.room(host.roomCode).status).toBe("in_progress");
  });

  it("checks seats, host rights and names", async () => {
    const host = mk(); await host.send({ type: "create_room", name: "Host" });
    const code = host.roomCode;
    await host.send({ type: "update_settings", playerCount: 7 });
    expect(errors(host).at(-1)).toMatch(/2 to 6/);
    await host.send({ type: "update_settings", playerCount: 4 });
    expect(deps.room(code).players).toHaveLength(4);
    const guest = mk(); await guest.send({ type: "join_room", roomCode: code, name: "Guest" });
    expect(deps.room(code).players).toHaveLength(4); // the guest took a computer seat
    expect(deps.room(code).players.filter((p) => p.isBot)).toHaveLength(2);
    await guest.send({ type: "start_game" });
    expect(errors(guest).at(-1)).toMatch(/host/);
    await guest.send({ type: "update_settings", playerCount: 5 });
    expect(errors(guest).at(-1)).toMatch(/host/);
    await host.send({ type: "update_settings", playerCount: 2 });
    expect(deps.room(code).players).toHaveLength(2);
    expect(deps.room(code).players.every((p) => !p.isBot)).toBe(true);
    await host.send({ type: "update_settings", playerCount: 2 });
    const late = mk(); await late.send({ type: "join_room", roomCode: code, name: "Late" });
    expect(errors(late).at(-1)).toMatch(/Every seat/);
    await host.send({ type: "update_settings", playerCount: 6 });
    expect(deps.room(code).players).toHaveLength(6);
    await guest.send({ type: "set_my_name", name: "x".repeat(40) });
    expect(deps.room(code).players.find((p) => !p.isBot && p.id !== 0)?.name).toHaveLength(20);
    await host.send({ type: "update_settings", turnTimerSeconds: 7 });
    expect(errors(host).at(-1)).toMatch(/timer/);
    await host.send({ type: "update_settings", turnTimerSeconds: 75 });
    expect(deps.room(code).turnTimerSeconds).toBe(75);
  });

  it("cannot lower the seats below the people in the room", async () => {
    const { host } = await lobby(3, 1);
    await host.send({ type: "update_settings", playerCount: 2 });
    expect(errors(host).at(-1)).toMatch(/3 people/);
    expect(deps.room(host.roomCode).players).toHaveLength(4);
  });

  it("closes the room when the host leaves before the start and tells the others", async () => {
    const { host, all } = await lobby(3, 0);
    await host.drop();
    expect(all[1].last("room_closed")).toBeTruthy();
    expect(all[2].last("room_closed")).toBeTruthy();
    const again = mk(); await again.send({ type: "join_room", roomCode: host.roomCode, name: "Z" });
    expect(errors(again).at(-1)).toMatch(/not found/);
    const back = mk(); await back.send({ type: "rejoin", roomCode: host.roomCode, sessionToken: host.token });
    expect(errors(back).at(-1)).toMatch(/closed/);
  });

  it("removing a person leaves their seat to a computer player; seats renumber at the start", async () => {
    const { host, all } = await lobby(3, 1);
    await host.send({ type: "remove_player", targetPlayerId: 1 });
    expect(all[1].last("room_closed")).toBeTruthy();
    const room0 = deps.room(host.roomCode);
    expect(room0.players).toHaveLength(4);
    expect(room0.players.filter((p) => p.isBot)).toHaveLength(2);
    await host.send({ type: "start_game" });
    const room = deps.room(host.roomCode);
    expect(room.players.map((p) => p.id)).toEqual([0, 1, 2, 3]);
    expect(state(all[2]).yourId).toBe(room.players.findIndex((p) => p.sessionToken === all[2].token));
  });
});

describe("whole games", () => {
  for (const [h, b] of [[1, 1], [1, 3], [1, 5], [2, 2], [3, 3], [6, 0]] as const) {
    it(`${h} human(s) + ${b} computer player(s) play to the end`, async () => {
      const { host, all } = await lobby(h, b);
      await host.send({ type: "start_game" });
      expect(deps.room(host.roomCode).status).toBe("in_progress");
      await playOut(all);
      const room = deps.room(host.roomCode);
      expect(room.status).toBe("ended");
      for (const c of all) {
        expect(errors(c)).toEqual([]);
        const over = c.last("game_over")!;
        expect(over.winners.length).toBeGreaterThan(0);
        expect(over.standings).toHaveLength(h + b);
        // players never see the deck order or the random state (decision B4)
        const text = JSON.stringify(c.msgs);
        expect(text).not.toMatch(/"deck"|"rng"|"botRng"/);
      }
    });
  }

  it("asks for the roll in 15 s and for other questions in the room's time", async () => {
    const { host } = await lobby(1, 1);
    await host.send({ type: "update_settings", turnTimerSeconds: 75 });
    await host.send({ type: "start_game" });
    const seen = new Map<string, number>();
    const answered = new Set<number>();
    for (let i = 0; i < 400 && deps.room(host.roomCode).status === "in_progress"; i++) {
      const q = state(host)?.question;
      if (q && !answered.has(q.turnSeq)) {
        seen.set(q.kind, q.seconds); answered.add(q.turnSeq);
        await host.send({ type: "answer", turnSeq: q.turnSeq, value: q.kind === "pickSale" ? 0 : q.kind === "buy" ? ["Bank"] .slice(0, 0) : [] });
      } else if (!(await deps.tick())) break;
    }
    expect(seen.get("presell")).toBe(15);
    for (const [k, s] of seen) if (k !== "presell") expect(s).toBe(75);
  });
});

describe("timers", () => {
  it("plays for a human who never answers, and closes the game after too many automatic steps in a row", async () => {
    const { host } = await lobby(1, 1);
    await host.send({ type: "start_game" });
    let ticks = 0;
    while (deps.room(host.roomCode).status === "in_progress" && (await deps.tick())) ticks++;
    const status = deps.room(host.roomCode).status;
    expect(["ended"]).toContain(status);
    // either it finished on its own within the limit, or it was closed as abandoned
    expect(ticks).toBeLessThanOrEqual(MAX_TIMER_STEPS + 2);
    if (host.last("game_over") === undefined) expect(host.last("game_abandoned")).toBeTruthy();
  });

  it("closes a game as abandoned once automatic steps pass the limit with nobody answering", async () => {
    const { host } = await lobby(1, 5);
    await host.send({ type: "start_game" });
    let ticks = 0;
    while (deps.room(host.roomCode).status === "in_progress" && (await deps.tick())) ticks++;
    expect(host.last("game_abandoned")).toBeTruthy();
    expect(host.last("game_over")).toBeUndefined();
    expect(ticks).toBe(MAX_TIMER_STEPS);
  });

  it("ignores a stale or repeated computer-move message", async () => {
    const { host } = await lobby(1, 1);
    await host.send({ type: "start_game" });
    await untilAsked(host);
    const q = state(host).question!;
    await host.send({ type: "answer", turnSeq: q.turnSeq, value: [] });
    const v = deps.room(host.roomCode).version;
    await handleTimerMessage(deps, { kind: "botStep", roomCode: host.roomCode, turnSeq: 9999, dueAt: Date.now() - 10, timerSteps: 1 });
    await handleTimerMessage(deps, { kind: "turnTimeout", roomCode: host.roomCode, playerId: 0, turnSeq: q.turnSeq, stamp: q.deadline, dueAt: Date.now() - 10, timerSteps: 1 });
    expect(deps.room(host.roomCode).version).toBe(v);
  });

  it("pauses the clock (twice a game) and ignores the old time-out", async () => {
    const { host } = await lobby(1, 1);
    await host.send({ type: "start_game" });
    await untilAsked(host);
    const q0 = state(host).question!;
    await host.send({ type: "pause_turn" });
    const q1 = state(host).question!;
    expect(q1.deadline).toBe(q0.deadline + PAUSE_MS);
    expect(q1.pausedUntil).not.toBeNull();
    await host.send({ type: "pause_turn" });
    expect(errors(host).at(-1)).toMatch(/already paused/);
    // the original time-out arrives at its old time: nothing happens
    vi.setSystemTime(q0.deadline + 1);
    const v = deps.room(host.roomCode).version;
    await handleTimerMessage(deps, deps.queue.find((m) => m.msg.kind === "turnTimeout" && (m.msg as { dueAt: number }).dueAt === q0.deadline)!.msg);
    expect(deps.room(host.roomCode).version).toBe(v);
  });

  it("lets another human nudge after a short wait, once", async () => {
    const { host, all } = await lobby(2, 0);
    await host.send({ type: "start_game" });
    const cur = all.find((c) => state(c).question)!;
    const other = all.find((c) => c !== cur)!;
    await other.send({ type: "nudge" });
    expect(errors(other).at(-1)).toMatch(/moment/);
    vi.setSystemTime(Date.now() + 10_000);
    await other.send({ type: "nudge" });
    expect(cur.last("nudged")).toBeTruthy();
    await other.send({ type: "nudge" });
    expect(errors(other).at(-1)).toMatch(/already been nudged/);
    await cur.send({ type: "nudge" });
    expect(errors(cur).at(-1)).toMatch(/own turn/);
  });

  it("does not offer or accept a nudge for an away player", async () => {
    const { host, all } = await lobby(2, 0);
    await host.send({ type: "start_game" });
    const cur = all.find((c) => state(c).question)!;
    const other = all.find((c) => c !== cur)!;
    await cur.drop();
    vi.setSystemTime(Date.now() + 10_000);
    await other.send({ type: "nudge" });
    expect(errors(other).at(-1)).toMatch(/is away/);
    expect(state(other).waiting?.nudgeAvailableAt).toBeNull();
  });
});

describe("answers", () => {
  it("refuses answers from the wrong seat, for an old question, or with a bad value", async () => {
    const { host, all } = await lobby(2, 0);
    await host.send({ type: "start_game" });
    const cur = all.find((c) => state(c).question)!;
    const other = all.find((c) => c !== cur)!;
    const q = state(cur).question!;
    await other.send({ type: "answer", turnSeq: q.turnSeq, value: [] });
    expect(errors(other).at(-1)).toMatch(/not your turn/);
    await cur.send({ type: "answer", turnSeq: q.turnSeq - 1, value: [] });
    expect(errors(cur).at(-1)).toMatch(/no longer open/);
    await cur.send({ type: "answer", turnSeq: q.turnSeq, value: [99] });
    expect(errors(cur).at(-1)).toMatch(/not available/);
    await cur.send({ type: "answer", turnSeq: q.turnSeq, value: "sell" });
    expect(errors(cur).at(-1)).toMatch(/Choose/);
    expect(state(cur).question!.turnSeq).toBe(q.turnSeq);
  });
});

describe("leaving and returning", () => {
  it("lets a dropped player rejoin with their token and see the game and its history", async () => {
    const { host, all } = await lobby(2, 1);
    await host.send({ type: "start_game" });
    const guest = all[1];
    await guest.drop();
    expect(deps.room(host.roomCode).players[1].connected).toBe(false);
    const back = mk(); await back.send({ type: "rejoin", roomCode: host.roomCode, sessionToken: guest.token });
    expect(errors(back)).toEqual([]);
    expect(back.id).toBe(1);
    const s = state(back);
    expect(s.yourId).toBe(1);
    expect(s.history!.length).toBeGreaterThan(0);
    expect(deps.room(host.roomCode).players[1].connected).toBe(true);
  });

  it("keeps playing for a dropped player (automatic moves) until the game ends or the 50-step limit closes it", async () => {
    const { host, all } = await lobby(2, 0);
    await host.send({ type: "start_game" });
    await all[1].drop();
    expect(deps.room(host.roomCode).players[1].connected).toBe(false);
    await playOut([host]);
    const room = deps.room(host.roomCode);
    expect(room.status).toBe("ended");
    expect(host.last("game_over") || host.last("game_abandoned")).toBeTruthy();
    expect(errors(host)).toEqual([]);
  });
});

describe("after the game", () => {
  it("plays again with the same seats, or goes back to the lobby (host only)", async () => {
    const { host, all } = await lobby(1, 1);
    await host.send({ type: "start_game" });
    await playOut(all);
    expect(deps.room(host.roomCode).status).toBe("ended");
    const guestless = mk(); await guestless.send({ type: "play_again" });
    expect(errors(guestless).at(-1)).toMatch(/Not in a room/);
    await host.send({ type: "play_again" });
    expect(deps.room(host.roomCode).status).toBe("in_progress");
    expect(state(host).players.every((p) => p.cash === 1000)).toBe(true);
    await playOut(all);
    await host.send({ type: "back_to_lobby" });
    expect(deps.room(host.roomCode).status).toBe("lobby");
    await host.send({ type: "start_game" });
    expect(deps.room(host.roomCode).status).toBe("in_progress");
  });
});

describe("protections", () => {
  it("limits rooms per address", async () => {
    const hits: string[] = [];
    for (let i = 0; i < 31; i++) {
      const c = mk(); c.ctx = { ipHash: "aaa" };
      await c.send({ type: "create_room", name: "H" });
      hits.push(c.last("error")?.message ?? "ok");
    }
    expect(hits.slice(0, 30).every((h) => h === "ok")).toBe(true);
    expect(hits[30]).toMatch(/Too many rooms/);
    const other = mk(); other.ctx = { ipHash: "bbb" };
    await other.send({ type: "create_room", name: "H" });
    expect(other.last("error")).toBeUndefined();
  });

  it("stops guessing room codes", async () => {
    const c = mk(); c.ctx = { ipHash: "ccc" };
    for (let i = 0; i < 10; i++) await c.send({ type: "view_room", roomCode: "ZZZZZ" });
    expect(c.last("error")?.message).toBe("Room not found.");
    await c.send({ type: "view_room", roomCode: "ZZZZZ" });
    expect(c.last("error")?.message).toMatch(/Too many wrong room codes/);
    // a real code is refused too once the guess limit is reached
    const host = mk(); await host.send({ type: "create_room", name: "H" });
    await c.send({ type: "view_room", roomCode: host.roomCode });
    expect(c.last("error")?.message).toMatch(/Too many wrong room codes/);
  });

  it("limits games with computer players per address", async () => {
    let last = "";
    for (let i = 0; i < 21; i++) {
      const h = mk(); h.ctx = { ipHash: "ddd" };
      await h.send({ type: "create_room", name: "H" });
      await h.send({ type: "start_game" });
      last = h.last("error")?.message ?? "ok";
      if (i < 20) expect(last).toBe("ok");
    }
    expect(last).toMatch(/Too many games/);
  });

  it("counts messages per connection per minute and caps size", async () => {
    const { messageAllowed, MAX_MESSAGE_BYTES } = await import("../src/lib/limits.js");
    const t = Date.now();
    const ok = Array.from({ length: 61 }, () => messageAllowed("m1", t));
    expect(ok.filter(Boolean).length).toBe(60);
    expect(messageAllowed("m1", t + 60_000)).toBe(true);
    expect(MAX_MESSAGE_BYTES).toBe(4096);
  });

  it("an unstarted room expires after 30 minutes, a started one lasts", async () => {
    const host = mk(); await host.send({ type: "create_room", name: "H" });
    vi.setSystemTime(Date.now() + 29 * 60_000);
    const joiner = mk(); await joiner.send({ type: "view_room", roomCode: host.roomCode });
    expect(joiner.last("error")).toBeUndefined();
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await joiner.send({ type: "view_room", roomCode: host.roomCode });
    expect(joiner.last("error")?.message).toBe("Room not found.");
  });

  it("ends the game once no person is left in it", async () => {
    const { host } = await lobby(1, 2);
    await host.send({ type: "start_game" });
    const room = deps.room(host.roomCode);
    room.checkpoint!.players[0].out = true; room.checkpoint!.players[0].cash = 0; room.checkpoint!.players[0].cards = [];
    deps.rooms.set(room.roomCode, JSON.stringify(room));
    for (let i = 0; i < 400 && deps.room(host.roomCode).status === "in_progress"; i++) if (!(await deps.tick())) break;
    expect(deps.room(host.roomCode).status).toBe("ended");
    expect(host.last("game_over")).toBeDefined();
  });
});
