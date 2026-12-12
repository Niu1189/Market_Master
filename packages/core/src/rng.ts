export interface StatefulRng extends Rng { state(): number }
export interface Rng {
  int(a: number, b: number): number;       // inclusive
  index(n: number): number;                // 0..n-1
  shuffle<T>(arr: T[]): void;
  choice<T>(arr: T[]): T;
}
/** Seedable generator (mulberry32). Pass no seed for random play. makeRng(r.state()) continues the same stream exactly. */
export function makeRng(seed?: number): StatefulRng {
  let s = (seed ?? Math.floor(Math.random() * 2 ** 32)) >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r: StatefulRng = {
    state: () => s,
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    index: (n) => Math.floor(next() * n),
    shuffle(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } },
    choice: (arr) => arr[Math.floor(next() * arr.length)],
  };
  return r;
}
