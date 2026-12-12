// Market Master board data and constants (rules R1–R12, change log v1.3). Mirrors /home/claude/mm-sim/mm_engine.py.
export type Square = "Start" | "Invest" | "Boom" | "Tax" | "Chance" | "Inflation" | "Boring" | "PayDay" | "Expansion" | "Crash" | "Recession" | "Finish";
export type Asset = "StartUp" | "BlueChip" | "Commodity" | "RealEstate" | "CorpBond" | "GovtBond";

export const BOARD: Square[] = ["Start", "Invest", "Boom", "Tax", "Chance", "Inflation", "Boring", "Chance", "PayDay", "Expansion",
  "Tax", "Invest", "Crash", "Chance", "Boring", "Recession", "Invest", "Chance", "PayDay", "Recession",
  "Chance", "Boring", "Invest", "Boom", "Chance", "Tax", "PayDay", "Invest", "Boom", "Inflation",
  "Chance", "Invest", "Expansion", "Tax", "PayDay", "Boring", "Chance", "Inflation", "Invest", "Recession",
  "PayDay", "Chance", "Invest", "Tax", "Recession", "Chance", "Boring", "Tax", "Invest", "Boom",
  "Chance", "PayDay", "Crash", "Finish"];
export const FINISH = BOARD.length - 1; // 53

export interface AssetInfo { label: string; swing: number; risk: number; reward: number; liquidity: number }
export const ASSETS: Record<Asset, AssetInfo> = {
  StartUp: { label: "Start-up Stock", swing: 600, risk: 5, reward: 5, liquidity: 1 },
  BlueChip: { label: "Blue Chip Stock", swing: 500, risk: 4, reward: 4, liquidity: 5 },
  Commodity: { label: "Commodity Stock", swing: 400, risk: 3, reward: 4, liquidity: 3 },
  RealEstate: { label: "Real Estate", swing: 300, risk: 4, reward: 4, liquidity: 1 },
  CorpBond: { label: "Corporate Bond", swing: 200, risk: 3, reward: 2, liquidity: 4 },
  GovtBond: { label: "Government Bond", swing: 100, risk: 1, reward: 2, liquidity: 5 },
};
export const ASSET_NAMES = Object.keys(ASSETS) as Asset[];
export const START_ROLL: Record<number, Asset> = { 1: "StartUp", 2: "BlueChip", 3: "Commodity", 4: "RealEstate", 5: "CorpBond", 6: "GovtBond" };
export const PRICE = 300, START_CASH = 1000, FINISH_BONUS = 100;
export const SQUARE_AMOUNT: Partial<Record<Square, number>> = { Tax: -200, Inflation: -100, PayDay: 200 };
export const MARKET: Partial<Record<Square, number>> = { Boom: 1, Crash: -1, Expansion: 0.5, Recession: -0.5 };
// K4: ascending risk, then reward, then (descending) liquidity
export const RISK_ORDER: Asset[] = [...ASSET_NAMES].sort((a, b) => {
  const x = ASSETS[a], y = ASSETS[b];
  return x.risk - y.risk || x.reward - y.reward || y.liquidity - x.liquidity;
});

export type Chance = { kind: "cash" | "skip" | "charity"; amt: number };
const rep = (n: number, c: Chance): Chance[] => Array.from({ length: n }, () => ({ ...c }));
export const CHANCE: Chance[] = [
  ...rep(4, { kind: "cash", amt: 200 }), ...rep(5, { kind: "cash", amt: 100 }), ...rep(5, { kind: "cash", amt: 50 }),
  ...rep(4, { kind: "cash", amt: 500 }), ...rep(4, { kind: "skip", amt: 0 }), ...rep(4, { kind: "charity", amt: 50 }),
  ...rep(13, { kind: "cash", amt: -100 }), ...rep(2, { kind: "cash", amt: -50 }),
];
if (CHANCE.length !== 41) throw new Error("Chance deck must hold 41 cards");

export const SALE_MULT = [0.5, 1, 2]; // R7: dice 1–2 half, 3–4 full, 5–6 double
export const PLAYERS_MIN = 2, PLAYERS_MAX = 6;

function landProbs(start: number): number[] {
  const p = new Array(FINISH + 1).fill(0); p[start] = 1;
  for (let i = start; i < FINISH; i++) for (let d = 1; d <= 6; d++) p[Math.min(FINISH, i + d)] += p[i] / 6;
  return p;
}
export const FWD: number[] = Array.from({ length: FINISH + 1 }, (_, i) =>
  landProbs(i).reduce((s, pj, j) => s + (j > i ? pj * (MARKET[BOARD[j]] ?? 0) : 0), 0));
export const SALE_PREMIUM = PRICE * (SALE_MULT.reduce((a, b) => a + b, 0) / 3 - 1);
