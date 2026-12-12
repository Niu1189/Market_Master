import { describe, expect, it } from "vitest";
import { startGame } from "../src/game.js";
import { makeRng } from "../src/rng.js";
import { makeBot } from "../src/policies.js";

describe("bots", () => {
  it("1000 games of mixed levels all finish with a winner and no negative cash", () => {
    const rng = makeRng(7); const lv = ["easy", "medium", "hard"] as const;
    for (let i = 0; i < 1000; i++) {
      const n = 2 + (i % 5);
      const g = startGame(Array.from({ length: n }, (_, k) => makeBot(lv[(i + k) % 3])), rng);
      const r = g.play();
      expect(r.winners.length).toBeGreaterThan(0);
      for (const p of g.players) expect(p.cash).toBeGreaterThanOrEqual(0);
    }
  });
  it("Hard beats Easy more than half the time (measured 65% in the Python sim)", () => {
    const rng = makeRng(11); let hard = 0, n = 4000;
    for (let i = 0; i < n; i++) {
      const pols = i % 2 ? [makeBot("hard"), makeBot("easy")] : [makeBot("easy"), makeBot("hard")];
      const r = startGame(pols, rng).play();
      if (!r.shared && pols[r.winner].name === "hard") hard++;
    }
    expect(hard / n).toBeGreaterThan(0.58); expect(hard / n).toBeLessThan(0.72);
  });
});
