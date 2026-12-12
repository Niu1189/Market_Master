import { Asset, BOARD, PRICE, Square } from "./data.js";
import { GameEvent } from "./game.js";

export const SQ_LONG: Record<Square, string> = { Start: "Start", Invest: "Invest", Boom: "Market Boom", Tax: "Tax", Chance: "Chance", Inflation: "Inflation", Boring: "Boring", PayDay: "Pay Day", Expansion: "Economic Expansion", Crash: "Market Crash", Recession: "Economic Recession", Finish: "Finish" };
export const ASSET_SHORT: Record<Asset, string> = { StartUp: "Start-up", BlueChip: "Blue Chip", Commodity: "Commodity", RealEstate: "Real Estate", CorpBond: "Corp Bond", GovtBond: "Govt Bond" };
export const inr = (n: number) => "₹" + n.toLocaleString("en-IN");

/** One line of the history for an event. Used by the server (stored history) and the page (live log). */
export function describeEvent(e: GameEvent, names: string[]): string {
  const n = (s: number) => names[s] ?? `Player ${s + 1}`;
  switch (e.t) {
    case "roll": return `${n(e.seat)} rolled ${e.die} and moved to ${e.to} (${SQ_LONG[BOARD[e.to]]}).`;
    case "sale": return `${n(e.seat)} sold ${ASSET_SHORT[e.card]} (die ${e.die}) for ${inr(e.price)}${e.forced ? ", to pay a charge" : ""}.`;
    case "buy": return `${n(e.seat)} bought ${ASSET_SHORT[e.card]} for ${inr(PRICE)}.`;
    case "pay": return `${n(e.seat)} paid ${inr(e.amount)} (${e.why}).`;
    case "receive": return `${n(e.seat)} received ${inr(e.amount)} (${e.why}).`;
    case "chance": return `${n(e.seat)} drew Chance: ${e.card.kind === "skip" ? "Time Correction, miss next turn" : e.card.kind === "charity" ? `Charity, pay ${inr(e.card.amt)} and move 3` : e.card.amt > 0 ? `+${inr(e.card.amt)}` : `−${inr(-e.card.amt)}`}.`;
    case "skip": return `${n(e.seat)} misses this turn (Time Correction).`;
    case "move": return `${n(e.seat)} moved to ${e.to} (${e.why}).`;
    case "bankrupt": return `${n(e.seat)} is bankrupt and out of the game.`;
    case "finish": return `${n(e.seat)} reached Finish and gets ${inr(e.bonus)}.`;
    case "end": return "Game over.";
  }
}
