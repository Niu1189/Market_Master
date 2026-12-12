import { Asset, ASSET_NAMES, PRICE } from "./data.js";
import { Checkpoint, Game, GameEvent, Policy, Prompt } from "./game.js";
import { makeRng } from "./rng.js";
import { AutoPlay } from "./policies.js";

export interface TurnState {
  game: Game;
  /** The question now open for a human seat, or null when the turn is finished. */
  prompt: Prompt | null;
  /** Every event of this turn so far (the server sends only the ones after what it already sent). */
  events: GameEvent[];
  done: boolean;
}

/**
 * Carry on a game from a checkpoint taken at the start of a turn: replay that one turn with the answers given so far (decision B3).
 * `policies` are the seats' brains in seat order; human seats use `Human`.
 */
export function resumeTurn(cp: Checkpoint, policies: Policy[], answers: unknown[] = []): TurnState {
  const g = new Game(policies, makeRng(cp.rng), { restore: cp, botRng: makeRng(cp.botRng) });
  if (g.over) return { game: g, prompt: null, events: [], done: true };
  const it = g.step();
  let r = it.next();
  let i = 0;
  while (!r.done) {
    if (i >= answers.length) return { game: g, prompt: r.value, events: g.events, done: false };
    r = it.next(answers[i++]);
  }
  return { game: g, prompt: null, events: g.events, done: true };
}

export type Checked = { ok: true; answer: unknown } | { ok: false; error: string };

/** Check a player's answer against the open question before it is used. Never trust the page. */
export function checkAnswer(prompt: Prompt, answer: unknown, game: Game): Checked {
  const pl = game.players[prompt.seat];
  const bad = (error: string): Checked => ({ ok: false, error });
  if (prompt.kind === "presell") {
    if (!Array.isArray(answer)) return bad("Choose which cards to sell, or none.");
    const set = new Set<number>();
    for (const x of answer) { if (!Number.isInteger(x) || x < 0 || x >= pl.cards.length || set.has(x)) return bad("That card is not available."); set.add(x); }
    return { ok: true, answer: [...set] };
  }
  if (prompt.kind === "buy") {
    if (!Array.isArray(answer) || answer.length > prompt.maxCards) return bad(`You can buy up to ${prompt.maxCards} cards.`);
    for (const a of answer) if (!ASSET_NAMES.includes(a as Asset)) return bad("That card does not exist.");
    if (answer.length * PRICE > pl.cash) return bad("Not enough cash.");
    return { ok: true, answer };
  }
  if (!Number.isInteger(answer) || (answer as number) < 0 || (answer as number) >= pl.cards.length) return bad("Choose a card to sell.");
  return { ok: true, answer };
}

/** The answer used when a human's timer runs out: auto-play (one mid-risk card keeping Rs 300; no voluntary sales; forced sales lowest Reward first). */
export function autoAnswer(prompt: Prompt, game: Game): unknown {
  const auto = new AutoPlay(), v = game.view(), pl = game.pub(game.players[prompt.seat]);
  if (prompt.kind === "presell") return [];
  if (prompt.kind === "buy") return auto.buy(v, pl).slice(0, prompt.maxCards);
  return auto.pickSale(v, pl);
}
