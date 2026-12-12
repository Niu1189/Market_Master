import { Asset, ASSETS, ASSET_NAMES, FWD, PRICE, RISK_ORDER, SALE_PREMIUM } from "./data.js";
import { BasePolicy, PublicPlayer, View } from "./game.js";

export class Easy extends BasePolicy {
  name = "easy";
  buy(g: View, pl: PublicPlayer): Asset[] { return pl.cash - PRICE >= 300 ? [g.pick(RISK_ORDER.slice(2, 4))] : []; }
}
export class Medium extends BasePolicy {
  name = "medium";
  buy(g: View, pl: PublicPlayer): Asset[] {
    const out: Asset[] = []; let cash = pl.cash;
    while (cash - PRICE >= 300 && out.length < 2) { out.push(g.pick(RISK_ORDER.slice(2, 4))); cash -= PRICE; }
    return out;
  }
  presell(_g: View, pl: PublicPlayer): number[] { return pl.pos >= 30 ? pl.cards.map((_, i) => i) : []; }
}
export class Hard extends BasePolicy {
  name = "hard";
  constructor(public reserve = 100, public sellMargin = 0) { super(); }
  hold(a: Asset, pos: number) { return FWD[pos] * ASSETS[a].swing; }
  buy(_g: View, pl: PublicPlayer): Asset[] {
    const out: Asset[] = []; let cash = pl.cash;
    const best = ASSET_NAMES.reduce((b, a) => (this.hold(a, pl.pos) > this.hold(b, pl.pos) ? a : b));
    while (cash - PRICE >= this.reserve && this.hold(best, pl.pos) > -SALE_PREMIUM) { out.push(best); cash -= PRICE; }
    return out;
  }
  presell(_g: View, pl: PublicPlayer): number[] { return pl.cards.flatMap((a, i) => (this.hold(a, pl.pos) < SALE_PREMIUM + this.sellMargin ? [i] : [])); }
  pickSale(_g: View, pl: PublicPlayer): number {
    let best = 0; pl.cards.forEach((c, i) => { if (this.hold(c, pl.pos) < this.hold(pl.cards[best], pl.pos)) best = i; });
    return best;
  }
}
/** Seat controlled through the UI. Used only as a marker; the engine prompts instead of calling these. */
export class Human extends BasePolicy { name = "human"; human = true; }
/** Auto-play when a human's turn times out: one mid-pool card keeping ₹300, no voluntary sales; forced sales lowest Reward first. */
export class AutoPlay extends BasePolicy {
  name = "auto";
  buy(g: View, pl: PublicPlayer): Asset[] { return pl.cash - PRICE >= 300 ? [g.pick(RISK_ORDER.slice(2, 4))] : []; }
}
export const makeBot = (level: "easy" | "medium" | "hard") => (level === "easy" ? new Easy() : level === "medium" ? new Medium() : new Hard());
