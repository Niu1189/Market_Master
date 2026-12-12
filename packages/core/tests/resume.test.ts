// Decision B3/B4: a game can be saved at the start of any turn and carried on, with the same result as playing straight through;
// computer players cannot see the dice, the seed or the Chance deck.
import { describe, expect, it } from "vitest";
import { Asset, ASSET_NAMES } from "../src/data.js";
import { BasePolicy, Game, GameEvent, Policy, Prompt, View } from "../src/game.js";
import { Easy, Hard, Human, Medium } from "../src/policies.js";
import { makeRng } from "../src/rng.js";
import { autoAnswer, checkAnswer, resumeTurn } from "../src/turn.js";

const mkPolicies = (): Policy[] => [new Human(), new Medium(), new Human(), new Hard(), new Easy()];

/** A deterministic stand-in for human choices, with its own random stream, so both ways of playing give the same answers. */
function answerer(seed: number) {
  const r = makeRng(seed);
  return (p: Prompt, g: Game): unknown => {
    const pl = g.players[p.seat];
    if (p.kind === "presell") return r.int(0, 3) === 0 && pl.cards.length ? [r.index(pl.cards.length)] : [];
    if (p.kind === "buy") return Array.from({ length: r.int(0, p.maxCards) }, () => r.choice(ASSET_NAMES));
    return r.index(pl.cards.length);
  };
}

function straight(seed: number) {
  const g = new Game(mkPolicies(), makeRng(seed), { botRng: makeRng(seed + 1) });
  const ans = answerer(seed + 2), it = g.run();
  let r = it.next();
  while (!r.done) r = it.next(ans(r.value, g));
  return { result: g.result(), events: JSON.stringify(g.events) };
}

/** Same game, but the server "forgets" everything between questions: every answer rebuilds the game from the turn's checkpoint. */
function resumed(seed: number) {
  const g0 = new Game(mkPolicies(), makeRng(seed), { botRng: makeRng(seed + 1) });
  let cp = g0.checkpoint(); const ans = answerer(seed + 2);
  const all: GameEvent[] = []; let guard = 0;
  for (;;) {
    if (++guard > 20000) throw new Error("no end");
    const answers: unknown[] = [];
    let st = resumeTurn(cp, mkPolicies(), answers);
    while (!st.done) { answers.push(ans(st.prompt!, st.game)); st = resumeTurn(cp, mkPolicies(), answers); }
    all.push(...st.events);
    cp = st.game.checkpoint();
    if (st.game.over) return { result: st.game.result(), events: JSON.stringify(all) };
  }
}

describe("save and resume", () => {
  it("resuming at every question gives the same game as playing straight through (25 games)", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const a = straight(seed * 97), b = resumed(seed * 97);
      expect(b.result).toEqual(a.result);
      expect(b.events).toBe(a.events);
    }
  });
  it("a checkpoint round-trips through JSON", () => {
    const g = new Game(mkPolicies(), makeRng(5), { botRng: makeRng(6) });
    const cp = JSON.parse(JSON.stringify(g.checkpoint()));
    const back = new Game(mkPolicies(), makeRng(cp.rng), { restore: cp, botRng: makeRng(cp.botRng) });
    expect(back.checkpoint()).toEqual(g.checkpoint());
  });
});

describe("answers are checked", () => {
  const g = new Game(mkPolicies(), makeRng(3), { botRng: makeRng(4) });
  it("refuses bad answers", () => {
    expect(checkAnswer({ kind: "presell", seat: 0 }, [5], g).ok).toBe(false);
    expect(checkAnswer({ kind: "presell", seat: 0 }, [0, 0], g).ok).toBe(false);
    expect(checkAnswer({ kind: "presell", seat: 0 }, "x", g).ok).toBe(false);
    expect(checkAnswer({ kind: "buy", seat: 0, maxCards: 2 }, ["BlueChip", "BlueChip", "BlueChip"], g).ok).toBe(false);
    expect(checkAnswer({ kind: "buy", seat: 0, maxCards: 2 }, ["Gold"], g).ok).toBe(false);
    expect(checkAnswer({ kind: "pickSale", seat: 0, shortfall: 10 }, 9, g).ok).toBe(false);
  });
  it("accepts good ones, and auto-play answers pass the same check", () => {
    expect(checkAnswer({ kind: "buy", seat: 0, maxCards: 2 }, ["BlueChip"], g)).toEqual({ ok: true, answer: ["BlueChip"] });
    for (const p of [{ kind: "presell", seat: 0 }, { kind: "buy", seat: 0, maxCards: 2 }, { kind: "pickSale", seat: 0, shortfall: 10 }] as Prompt[])
      expect(checkAnswer(p, autoAnswer(p, g), g).ok).toBe(true);
  });
});

describe("computer players cannot peek", () => {
  it("get a copy of the public game only, with no dice, seed or deck", () => {
    const seen: View[] = [];
    class Spy extends BasePolicy { buy(v: View) { seen.push(v); return [] as Asset[]; } presell(v: View) { seen.push(v); return []; } }
    const g = new Game([new Spy(), new Spy()], makeRng(9), { botRng: makeRng(10) });
    g.play(60);
    expect(seen.length).toBeGreaterThan(0);
    for (const v of seen) {
      expect(Object.keys(v).sort()).toEqual(["pick", "players"]);
      expect(Object.keys(v.players[0]).sort()).toEqual(["cards", "cash", "out", "pos", "seat", "skip"]);
    }
  });
  it("changing what a bot is given does not change the game", () => {
    class Vandal extends BasePolicy { presell(v: View) { (v.players as any[]).length = 0; (v.players[0] as any) = null; return []; } }
    const a = new Game([new Vandal(), new Easy()], makeRng(21), { botRng: makeRng(22) });
    const b = new Game([new BasePolicy(), new Easy()], makeRng(21), { botRng: makeRng(22) });
    expect(JSON.stringify(a.play().worths)).toBe(JSON.stringify(b.play().worths));
  });
});
