import { Square } from "core/data.js";
export { SQ_LONG, ASSET_SHORT, inr } from "core/describe.js";
export const SQ_SHORT: Record<Square, string> = { Start: "Start", Invest: "Inv", Boom: "Boom", Tax: "Tax", Chance: "?", Inflation: "Infl", Boring: "–", PayDay: "Pay", Expansion: "Exp", Crash: "Crash", Recession: "Rec", Finish: "End" };
export const SQ_COLOR: Record<Square, string> = { Start: "#d9d9d0", Invest: "#2f6fd6", Boom: "#1f8a4c", Tax: "#e07b1a", Chance: "#c9a400", Inflation: "#8a8a80", Boring: "#b9b9ae", PayDay: "#2aa7a0", Expansion: "#59b36a", Crash: "#c8402f", Recession: "#d96a5b", Finish: "#23262b" };
export const SQ_INK: Record<Square, string> = { Start: "#23262b", Invest: "#fff", Boom: "#fff", Tax: "#1b1b1b", Chance: "#1b1b1b", Inflation: "#fff", Boring: "#23262b", PayDay: "#10110f", Expansion: "#10110f", Crash: "#fff", Recession: "#10110f", Finish: "#fff" };

export const TOKENS = [
  { sym: "₹", shape: "circle", fill: "#c8402f", ink: "#fff", name: "red" },
  { sym: "$", shape: "square", fill: "#3f6fd1", ink: "#fff", name: "blue" },
  { sym: "€", shape: "diamond", fill: "#f2b01e", ink: "#1b1b1b", name: "amber" },
  { sym: "£", shape: "triangle", fill: "#8e5bd6", ink: "#fff", name: "purple" },
  { sym: "¥", shape: "hexagon", fill: "#1d7f55", ink: "#fff", name: "green" },
  { sym: "₩", shape: "pentagon", fill: "#56b4e9", ink: "#10110f", name: "sky blue" },
] as const;
