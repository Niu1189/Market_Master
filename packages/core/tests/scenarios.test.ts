// Worked scenarios S01–S22 (rules R1–R12). Ported from /home/claude/mm-sim/scenarios.py; the engine must pass the same list.
import { describe, expect, it } from "vitest";
import { Asset, BOARD, CHANCE, Chance, FINISH } from "../src/data.js";
import { BasePolicy, Game, Policy, PublicPlayer, runSync, salePrice, startGame, worth } from "../src/game.js";
import { Rng } from "../src/rng.js";

class Rig implements Rng {
  constructor(public dice: number[] = []) {}
  int() { return this.dice.shift()!; }
  index() { return 0; }
  shuffle() {}
  choice<T>(a: T[]) { return a[0]; }
}
class Buys extends BasePolicy { constructor(public assets: Asset[]) { super(); } buy() { return [...this.assets]; } }
const mk = (n = 1, dice: number[] = [], policy?: Policy) => {
  const g = new Game(Array.from({ length: n }, () => policy ?? new BasePolicy()), new Rig(dice), { startCards: false });
  return { g, p: g.players[0] };
};
const sq = (name: string, nth = 0) => BOARD.map((s, i) => [s, i] as const).filter(([s]) => s === name)[nth][1];
const land = (g: Game, p: Game["players"][0]) => runSync(g.land(p));

describe("scenarios", () => {
  it("S01 starting card", () => { const g = new Game([new BasePolicy()], new Rig([3])); const p = g.players[0]; expect(p.cash).toBe(1000); expect(p.cards).toEqual(["Commodity"]); expect(worth(p)).toBe(1300); });
  it("S02 buying on Invest", () => { const { g, p } = mk(1, [], new Buys(Array(4).fill("BlueChip"))); p.cash = 940; p.pos = sq("Invest"); land(g, p); expect(p.cards).toEqual(["BlueChip", "BlueChip", "BlueChip"]); expect(p.cash).toBe(40); });
  it("S03 Boom pays per card", () => { const { g, p } = mk(); p.cards = ["StartUp", "BlueChip"]; p.cash = 500; p.pos = sq("Boom"); land(g, p); expect(p.cash).toBe(1600); expect(p.cards).toEqual(["StartUp", "BlueChip"]); expect(worth(p)).toBe(2200); });
  it("S04 Crash paid in cash", () => { const { g, p } = mk(); p.cards = ["StartUp", "BlueChip"]; p.cash = 1200; p.pos = sq("Crash"); land(g, p); expect(p.cash).toBe(100); expect(p.cards.length).toBe(2); expect(worth(p)).toBe(700); });
  it("S05 Expansion half a Boom", () => { const { g, p } = mk(); p.cards = ["StartUp", "GovtBond"]; p.cash = 0; p.pos = sq("Expansion"); land(g, p); expect(p.cash).toBe(350); });
  it("S06 Recession half a Crash", () => { const { g, p } = mk(); p.cards = ["StartUp", "Commodity"]; p.cash = 800; p.pos = sq("Recession"); land(g, p); expect(p.cash).toBe(300); expect(p.cards.length).toBe(2); });
  it("S07 no cards no effect", () => { const { g, p } = mk(); p.cash = 500; p.pos = sq("Crash"); land(g, p); expect(p.cash).toBe(500); expect(p.out).toBe(false); });
  it("S08 only the landing player", () => { const { g } = mk(2); const [a, b] = g.players; a.cards = ["StartUp"]; b.cards = ["StartUp"]; a.cash = b.cash = 1000; a.pos = sq("Crash"); land(g, a); expect(a.cash).toBe(400); expect(b.cash).toBe(1000); });
  it("S09 Crash forces sales", () => { const { g, p } = mk(1, [3, 6]); p.cards = ["StartUp", "BlueChip", "Commodity"]; p.cash = 940; p.pos = sq("Crash"); land(g, p); expect(p.cash).toBe(340); expect(p.cards).toEqual(["StartUp"]); expect(p.out).toBe(false); });
  it("S10 Tax with sale", () => { const { g, p } = mk(1, [1]); p.cards = ["GovtBond"]; p.cash = 150; p.pos = sq("Tax"); land(g, p); expect(p.cash).toBe(100); expect(p.cards).toEqual([]); expect(p.out).toBe(false); });
  it("S11 bankruptcy", () => { const { g, p } = mk(1, [1]); p.cards = ["Commodity"]; p.cash = 0; p.pos = sq("Tax"); land(g, p); expect(p.out).toBe(true); expect(p.cash).toBe(0); expect(p.cards).toEqual([]); });
  it("S12 sale price by dice", () => { const r = new Rig([1, 2, 3, 4, 5, 6]); expect([0, 1, 2, 3, 4, 5].map(() => salePrice(r, 300).price)).toEqual([150, 150, 300, 300, 600, 600]); });
  it("S13 selling before the roll", () => {
    class Sells extends BasePolicy { presell(_g: unknown, pl: PublicPlayer) { return pl.cards.map((_, i) => i); } }
    const { g, p } = mk(1, [5, 3, 1], new Sells()); p.cards = ["BlueChip", "Commodity"]; p.cash = 0; p.pos = 20; runSync(g.takeTurn(p));
    expect(p.cash).toBe(900); expect(p.cards).toEqual([]); expect(p.pos).toBe(21);
  });
  it("S14 Time Correction", () => { const { g, p } = mk(2); g.deck = [{ kind: "skip", amt: 0 }]; p.pos = sq("Chance"); land(g, p); expect(p.skip).toBe(true); expect(runSync(g.takeTurn(p))).toBe(false); expect(p.skip).toBe(false); });
  it("S15 Charity", () => { const { g, p } = mk(); g.deck = [{ kind: "cash", amt: 100 }, { kind: "charity", amt: 50 }]; p.cash = 500; p.pos = sq("Chance"); land(g, p); expect(p.pos).toBe(sq("Chance", 1)); expect(p.cash).toBe(550); });
  it("S16 reaching Finish", () => { const { g, p } = mk(2, [6]); const o = g.players[1]; p.pos = 50; p.cash = 1000; o.cash = 1000; const r = g.play(); expect(r.finisher).toBe(0); expect(p.cash).toBe(1100); expect(r.winner).toBe(0); });
  it("S17 last standing", () => { const { g, p } = mk(2, [1, 1]); const b = g.players[1]; p.cash = 0; p.cards = []; p.pos = sq("Tax") - 1; b.cash = 1000; const r = g.play(); expect(p.out).toBe(true); expect(r.winner).toBe(1); });
  it("S18 tie → more cards", () => { const { g, p: a } = mk(2); const b = g.players[1]; a.cash = 800; a.cards = ["GovtBond", "CorpBond"]; b.cash = 1100; b.cards = ["GovtBond"]; const r = g.result(); expect(worth(a)).toBe(1400); expect(worth(b)).toBe(1400); expect(r.winners).toEqual([0]); expect(r.shared).toBe(false); });
  it("S19 shared win", () => { const { g, p: a } = mk(2); const b = g.players[1]; a.cash = b.cash = 1000; a.cards = ["GovtBond"]; b.cards = ["CorpBond"]; const r = g.result(); expect(r.winners).toEqual([0, 1]); expect(r.shared).toBe(true); });
  it("S20 Charity into Finish", () => { const { g, p } = mk(2); g.deck = [{ kind: "charity", amt: 50 }]; p.cash = 500; p.pos = sq("Chance", 10); expect(p.pos).toBe(50); expect(land(g, p)).toBe(true); expect(p.pos).toBe(FINISH); expect(p.cash).toBe(450); });
  it("S21 2 to 6 players", () => { for (const [n, ok] of [[1, false], [2, true], [6, true], [7, false]] as const) { const f = () => startGame(Array.from({ length: n }, () => new BasePolicy()), new Rig(Array(20).fill(1))); if (ok) expect(f).not.toThrow(); else expect(f).toThrow(); } });
  it("S22 deck reshuffles", () => { const { g, p } = mk(2); g.deck = [] as Chance[]; p.pos = sq("Chance"); land(g, p); expect(g.deck.length).toBe(40); expect(CHANCE.length).toBe(41); });
});
