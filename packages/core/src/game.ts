import { Asset, ASSETS, BOARD, CHANCE, Chance, FINISH, FINISH_BONUS, MARKET, PLAYERS_MAX, PLAYERS_MIN, PRICE, SALE_MULT, SQUARE_AMOUNT, START_CASH, START_ROLL } from "./data.js";
import { makeRng, Rng, StatefulRng } from "./rng.js";

/** What a computer player may see: the public board (cash, cards, positions) and its own random stream. Never the dice, the seed or the Chance deck (decision B4). */
export interface PublicPlayer { readonly seat: number; readonly cash: number; readonly pos: number; readonly cards: readonly Asset[]; readonly skip: boolean; readonly out: boolean }
export interface View { readonly players: readonly PublicPlayer[]; pick<T>(arr: readonly T[]): T }

/** A computer player's brain. Human seats set `human: true`; the engine then asks the UI (yields a Prompt) instead. */
export interface Policy {
  name: string;
  human?: boolean;
  buy(v: View, pl: PublicPlayer): Asset[];
  presell(v: View, pl: PublicPlayer): number[];
  pickSale(v: View, pl: PublicPlayer): number;
}
export class BasePolicy implements Policy {
  name = "base";
  buy(_v: View, _pl: PublicPlayer): Asset[] { return []; }
  presell(_v: View, _pl: PublicPlayer): number[] { return []; }
  pickSale(_v: View, pl: PublicPlayer): number { // R11 default: lowest Reward first
    let best = 0;
    pl.cards.forEach((c, i) => { if (ASSETS[c].reward < ASSETS[pl.cards[best]].reward) best = i; });
    return best;
  }
}

export interface Player { seat: number; policy: Policy; cash: number; pos: number; cards: Asset[]; skip: boolean; out: boolean }
export const worth = (p: Player) => p.cash + PRICE * p.cards.length;

export type Prompt =
  | { kind: "presell"; seat: number }                                   // answer: number[] indexes of cards to sell before rolling (R6)
  | { kind: "buy"; seat: number; maxCards: number }                     // answer: Asset[] to buy on an Invest square (R2)
  | { kind: "pickSale"; seat: number; shortfall: number };              // answer: number, index of the card to sell (R11)

export type GameEvent =
  | { t: "roll"; seat: number; die: number; from: number; to: number }
  | { t: "sale"; seat: number; card: Asset; die: number; price: number; forced: boolean }
  | { t: "buy"; seat: number; card: Asset }
  | { t: "pay"; seat: number; amount: number; why: string }
  | { t: "receive"; seat: number; amount: number; why: string }
  | { t: "chance"; seat: number; card: Chance }
  | { t: "skip"; seat: number }
  | { t: "move"; seat: number; to: number; why: string }
  | { t: "bankrupt"; seat: number }
  | { t: "finish"; seat: number; bonus: number }
  | { t: "end"; winners: number[]; shared: boolean };

export type Run<T> = Generator<Prompt, T, any>;

export function salePrice(rng: Rng, value: number): { die: number; price: number } {
  const die = rng.int(1, 6);
  return { die, price: Math.trunc(value * SALE_MULT[die <= 2 ? 0 : die <= 4 ? 1 : 2]) };
}

export interface GameOpts { startCards?: boolean; botRng?: StatefulRng; restore?: Checkpoint }

/** Everything needed to carry on a game: taken at the start of a turn (decision B3). Contains the random state, so it must never be sent to players. */
export interface Checkpoint {
  players: { seat: number; cash: number; pos: number; cards: Asset[]; skip: boolean; out: boolean }[];
  deck: Chance[]; order: number[]; cursor: number; turns: number; finisher: number | null; over: boolean;
  rng: number; botRng: number; stats: Game["stats"];
}

export class Game {
  players: Player[]; deck: Chance[]; turns = 0; finisher: number | null = null; order: number[];
  events: GameEvent[] = [];
  stats = { forcedSales: 0, bankrupt: 0, skips: 0, buys: 0, voluntarySales: 0 };
  over = false;
  botRng: StatefulRng;
  constructor(policies: Policy[], public rng: Rng, opts: GameOpts = {}) {
    this.botRng = opts.botRng ?? makeRng();
    const cp = opts.restore;
    if (cp) {
      this.players = policies.map((policy, i) => ({ policy, ...cp.players[i], cards: [...cp.players[i].cards] }));
      this.deck = cp.deck.map((c) => ({ ...c })); this.order = [...cp.order]; this.cursor = cp.cursor; this.turns = cp.turns;
      this.finisher = cp.finisher; this.over = cp.over; this.stats = { ...cp.stats };
      return;
    }
    this.players = policies.map((policy, seat) => ({ seat, policy, cash: START_CASH, pos: 0, cards: [], skip: false, out: false }));
    if (opts.startCards ?? true) for (const pl of this.players) pl.cards.push(START_ROLL[rng.int(1, 6)]); // R1
    this.deck = CHANCE.map((c) => ({ ...c })); rng.shuffle(this.deck);
    const first = rng.index(this.players.length);
    const ids = this.players.map((_, i) => i);
    this.order = [...ids.slice(first), ...ids.slice(0, first)];
  }
  /** Snapshot for saving (B3). Only valid when the game uses seedable generators. */
  checkpoint(): Checkpoint {
    const r = this.rng as Partial<StatefulRng>;
    if (typeof r.state !== "function") throw new Error("checkpoint needs a seedable generator");
    return { players: this.players.map(({ seat, cash, pos, cards, skip, out }) => ({ seat, cash, pos, cards: [...cards], skip, out })),
      deck: this.deck.map((c) => ({ ...c })), order: [...this.order], cursor: this.cursor, turns: this.turns, finisher: this.finisher, over: this.over,
      rng: r.state(), botRng: this.botRng.state(), stats: { ...this.stats } };
  }
  /** What a computer player is allowed to see right now. */
  view(): View {
    return { players: this.players.map(({ seat, cash, pos, cards, skip, out }) => ({ seat, cash, pos, cards: [...cards], skip, out })), pick: (a) => this.botRng.choice(a as never[]) };
  }
  pub(pl: Player): PublicPlayer { const { seat, cash, pos, cards, skip, out } = pl; return { seat, cash, pos, cards: [...cards], skip, out }; }
  private emit(e: GameEvent) { this.events.push(e); }

  /** R3, R11: pay a charge; short of cash → sell cards at the dice price; still short → bankrupt. Returns false if bankrupt. */
  *pay(pl: Player, amount: number, why = "charge"): Run<boolean> {
    while (pl.cash < amount && pl.cards.length) {
      const idx: number = pl.policy.human ? yield { kind: "pickSale", seat: pl.seat, shortfall: amount - pl.cash } : pl.policy.pickSale(this.view(), this.pub(pl));
      const [card] = pl.cards.splice(idx, 1);
      const { die, price } = salePrice(this.rng, PRICE);
      pl.cash += price; this.stats.forcedSales++;
      this.emit({ t: "sale", seat: pl.seat, card, die, price, forced: true });
    }
    if (pl.cash < amount) {
      pl.cash = 0; pl.out = true; pl.cards = []; this.stats.bankrupt++;
      this.emit({ t: "bankrupt", seat: pl.seat });
      return false;
    }
    pl.cash -= amount;
    this.emit({ t: "pay", seat: pl.seat, amount, why });
    return true;
  }

  /** R10: per card owned, cash settlement; only the landing player is affected. */
  *market(pl: Player, factor: number, why: string): Run<void> {
    const total = Math.trunc(pl.cards.reduce((s, a) => s + ASSETS[a].swing * Math.abs(factor), 0));
    if (factor > 0) { pl.cash += total; if (total) this.emit({ t: "receive", seat: pl.seat, amount: total, why }); }
    else if (total) yield* this.pay(pl, total, why);
  }

  /** Returns true when the player reached Finish (game ends). */
  *land(pl: Player): Run<boolean> {
    const sq = BOARD[pl.pos];
    if (sq === "Invest") {
      const maxCards = Math.floor(pl.cash / PRICE);
      const want: Asset[] = pl.policy.human ? (maxCards > 0 ? yield { kind: "buy", seat: pl.seat, maxCards } : []) : pl.policy.buy(this.view(), this.pub(pl)); // no question when the cash cannot buy a card
      for (const a of want) if (pl.cash >= PRICE) { pl.cash -= PRICE; pl.cards.push(a); this.stats.buys++; this.emit({ t: "buy", seat: pl.seat, card: a }); }
    } else if (sq in MARKET) {
      yield* this.market(pl, MARKET[sq]!, sq);
    } else if (sq in SQUARE_AMOUNT) {
      const amt = SQUARE_AMOUNT[sq]!;
      if (amt > 0) { pl.cash += amt; this.emit({ t: "receive", seat: pl.seat, amount: amt, why: sq }); }
      else yield* this.pay(pl, -amt, sq);
    } else if (sq === "Chance") {
      if (!this.deck.length) { this.deck = CHANCE.map((c) => ({ ...c })); this.rng.shuffle(this.deck); } // K6
      const card = this.deck.pop()!;
      this.emit({ t: "chance", seat: pl.seat, card });
      if (card.kind === "cash") {
        if (card.amt > 0) { pl.cash += card.amt; this.emit({ t: "receive", seat: pl.seat, amount: card.amt, why: "Chance" }); }
        else yield* this.pay(pl, -card.amt, "Chance");
      } else if (card.kind === "skip") { pl.skip = true; this.stats.skips++; }
      else if (card.kind === "charity") {
        if (yield* this.pay(pl, card.amt, "Charity")) {
          pl.pos = Math.min(FINISH, pl.pos + 3);
          this.emit({ t: "move", seat: pl.seat, to: pl.pos, why: "Charity" });
          if (pl.pos === FINISH) return true;
          return yield* this.land(pl);
        }
      }
    }
    return false;
  }

  /** One turn. Returns true when the game has just ended by reaching Finish. */
  *takeTurn(pl: Player): Run<boolean> {
    if (pl.skip) { pl.skip = false; this.emit({ t: "skip", seat: pl.seat }); return false; }
    if (pl.cards.length) {
      const sell: number[] = pl.policy.human ? yield { kind: "presell", seat: pl.seat } : pl.policy.presell(this.view(), this.pub(pl));
      for (const idx of [...sell].sort((a, b) => b - a)) { // R6
        const [card] = pl.cards.splice(idx, 1);
        const { die, price } = salePrice(this.rng, PRICE);
        pl.cash += price; this.stats.voluntarySales++;
        this.emit({ t: "sale", seat: pl.seat, card, die, price, forced: false });
      }
    } else if (pl.policy.human) { yield { kind: "presell", seat: pl.seat }; } // nothing to sell: the prompt is just the Roll button
    const die = this.rng.int(1, 6), from = pl.pos;
    pl.pos = Math.min(FINISH, pl.pos + die);
    this.emit({ t: "roll", seat: pl.seat, die, from, to: pl.pos });
    return pl.pos === FINISH || (yield* this.land(pl));
  }

  alive() { return this.players.filter((p) => !p.out); }
  /** R12 */
  winners(): Player[] {
    const alive = this.alive(); if (!alive.length) return [];
    const top = Math.max(...alive.map(worth));
    const tied = alive.filter((p) => worth(p) === top);
    const most = Math.max(...tied.map((p) => p.cards.length));
    return tied.filter((p) => p.cards.length === most);
  }
  result() {
    const w = this.winners();
    return { winner: w[0]?.seat ?? -1, winners: w.map((p) => p.seat), shared: w.length > 1, turns: this.turns, finisher: this.finisher,
      worths: this.players.map((p) => (p.out ? 0 : worth(p))), out: this.players.map((p) => p.out), ...this.stats };
  }

  /** Whole game; used by tests and bot-vs-bot runs. Every seat must be a computer player. */
  play(maxTurns = 4000) {
    const r = this.run(maxTurns).next();
    if (!r.done) throw new Error("prompt in a computer-only game");
    return this.result();
  }
  cursor = 0;
  /** The seat whose turn it is (skips bankrupt seats). */
  current(): Player { while (this.players[this.order[this.cursor % this.order.length]].out) this.cursor++; return this.players[this.order[this.cursor % this.order.length]]; }
  /** One player's whole turn, including end-of-game checks. Yields Prompts for human seats. */
  *step(): Run<void> {
    const pl = this.current(); this.turns++;
    const finished: boolean = yield* this.takeTurn(pl);
    this.cursor++;
    if (finished && !pl.out) { pl.cash += FINISH_BONUS; this.finisher = pl.seat; this.emit({ t: "finish", seat: pl.seat, bonus: FINISH_BONUS }); this.finish(); return; }
    if (this.alive().length <= 1) this.finish();
  }
  /** The full game as a coroutine. */
  *run(maxTurns = 4000): Run<void> {
    while (!this.over) { if (this.turns >= maxTurns) throw new Error("game did not end"); yield* this.step(); }
  }
  private finish() { this.over = true; const w = this.winners(); this.emit({ t: "end", winners: w.map((p) => p.seat), shared: w.length > 1 }); }
}

export function startGame(policies: Policy[], rng: Rng, opts: GameOpts = {}): Game {
  if (policies.length < PLAYERS_MIN || policies.length > PLAYERS_MAX) throw new Error(`Market Master needs ${PLAYERS_MIN} to ${PLAYERS_MAX} players, got ${policies.length}`);
  return new Game(policies, rng, opts);
}
/** Run a coroutine to completion where no human prompt can occur. */
export function runSync<T>(it: Run<T>): T { const r = it.next(); if (!r.done) throw new Error("unexpected prompt"); return r.value; }
