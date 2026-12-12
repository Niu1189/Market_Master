/**
 * Market Master's spend guard ("the brake"). The rules live here; aws.ts does the AWS calls; handler.ts is the entry point.
 *
 * When the month's bill reaches the switch-off level (first $50), the budget tells the brake, which stops the LIVE game:
 *   stage 1 (at once):   no new connections (the connect route gets a limit of 0); games in progress carry on.
 *   stage 2 (2 h later): the whole game API gets a limit of 0 and the timer function is stopped. The page still loads.
 * Releasing it (restore) puts the saved limits back and raises the switch-off level by $25 for the rest of the month
 * (ceiling $100), so a release can't quietly leave the game running with no guard. On the 1st the level goes back to $50.
 * AWS bills update a few times a day, so the brake can act some hours after the level is crossed.
 */
export interface Limits { rate?: number; burst?: number }
export interface Saved { defaultRoute: Limits; connectRoute: Limits | null; timerReserved: number | null }
export interface State {
  paused: boolean;
  stage: 1 | 2 | null;
  reason: "budget" | "manual" | null;
  since: string | null;
  saved: Saved | null;
  level: number;
  levelMonth: string;
}
export type Command = { action: "status" } | { action: "pause"; immediate?: boolean; by?: string } | { action: "restore"; by?: string } | { action: "budget" } | { action: "tick" };

export interface Ports {
  getLimits(): Promise<Saved>;
  /** Sets the whole API stage's limit and, separately, the connect route's (null = remove the route's own limit). */
  setDefaultRoute(l: Limits): Promise<void>;
  setConnectRoute(l: Limits | null): Promise<void>;
  /** null removes the reservation. */
  setTimerReserved(n: number | null): Promise<void>;
  loadState(): Promise<State | null>;
  saveState(s: State): Promise<void>;
  /** Moves the budget's switch-off alert to a new dollar level. */
  setSwitchOffLevel(from: number, to: number): Promise<void>;
  email(subject: string, body: string): Promise<void>;
  now(): Date;
}

export const RULES = { baseLevel: 50, step: 25, ceiling: 100, stage1Minutes: 120 } as const;
const ZERO: Limits = { rate: 0, burst: 0 };
const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const fresh = (now: Date): State => ({ paused: false, stage: null, reason: null, since: null, saved: null, level: RULES.baseLevel, levelMonth: monthOf(now) });

export interface Result { ok: boolean; message: string; state: State }

export async function run(cmd: Command, p: Ports): Promise<Result> {
  const now = p.now();
  let state = (await p.loadState()) ?? fresh(now);
  // New month: the switch-off level goes back to $50 (the budget itself starts again at $0).
  if (state.levelMonth !== monthOf(now)) {
    if (state.level !== RULES.baseLevel) await p.setSwitchOffLevel(state.level, RULES.baseLevel);
    state = { ...state, level: RULES.baseLevel, levelMonth: monthOf(now) };
    await p.saveState(state);
  }
  switch (cmd.action) {
    case "status": return { ok: true, message: describe(state), state };
    case "budget": return pause(state, p, now, "budget", false, "the budget");
    case "pause": return pause(state, p, now, "manual", !!cmd.immediate, cmd.by ?? "someone");
    case "restore": return restore(state, p, cmd.by ?? "someone");
    case "tick": return tick(state, p, now);
  }
}

function describe(s: State): string {
  return s.paused ? `Paused, stage ${s.stage} (${s.reason}) since ${s.since}. Switch-off level $${s.level}.` : `Not paused. Switch-off level $${s.level}.`;
}

async function apply(stage: 1 | 2, p: Ports): Promise<void> {
  await p.setConnectRoute(ZERO);
  if (stage === 2) { await p.setDefaultRoute(ZERO); await p.setTimerReserved(0); }
}

async function pause(state: State, p: Ports, now: Date, reason: "budget" | "manual", immediate: boolean, by: string): Promise<Result> {
  if (state.paused) {
    if (immediate && state.stage === 1) { state.stage = 2; await p.saveState(state); await apply(2, p); await p.email("Market Master paused (stage 2)", `Moved to stage 2 by ${by}: the game API now refuses everything.`); }
    else await apply(state.stage ?? 1, p);
    return { ok: true, message: `Already paused. ${describe(state)}`, state };
  }
  const saved = await p.getLimits();
  const next: State = { ...state, paused: true, stage: immediate ? 2 : 1, reason, since: now.toISOString(), saved };
  await p.saveState(next); // saved before acting, so a crash part-way still remembers the old limits
  await apply(next.stage!, p);
  await p.email(
    `Market Master paused (stage ${next.stage})`,
    reason === "budget"
      ? `This month's AWS bill reached $${state.level}. New connections are refused now; the whole game stops in ${RULES.stage1Minutes / 60} hours. Release it with scripts/brake.sh restore (see DEPLOYMENT.md).`
      : `Paused by ${by} (stage ${next.stage}). Release it with scripts/brake.sh restore.`,
  );
  return { ok: true, message: `Paused: ${describe(next)}`, state: next };
}

async function tick(state: State, p: Ports, now: Date): Promise<Result> {
  if (!state.paused) return { ok: true, message: "Not paused.", state };
  if (state.stage === 1 && state.since && (now.getTime() - new Date(state.since).getTime()) / 60000 >= RULES.stage1Minutes) {
    state.stage = 2; await p.saveState(state);
    await apply(2, p);
    await p.email("Market Master paused (stage 2)", "The 2 hours are up: the game API now refuses everything. Release it with scripts/brake.sh restore.");
    return { ok: true, message: "Moved to stage 2.", state };
  }
  await apply(state.stage ?? 1, p); // re-applied each time, in case a deploy put the limits back
  return { ok: true, message: "Limits re-applied.", state };
}

async function restore(state: State, p: Ports, by: string): Promise<Result> {
  if (!state.paused || !state.saved) return { ok: true, message: "Not paused; nothing to restore.", state };
  const s = state.saved;
  await p.setDefaultRoute(s.defaultRoute);
  await p.setConnectRoute(s.connectRoute);
  await p.setTimerReserved(s.timerReserved);
  let level = state.level;
  if (state.reason === "budget") {
    const raised = Math.min(RULES.ceiling, level + RULES.step);
    if (raised !== level) await p.setSwitchOffLevel(level, raised);
    level = raised;
  }
  const next: State = { ...state, paused: false, stage: null, reason: null, since: null, saved: null, level };
  await p.saveState(next);
  await p.email("Market Master restored", `Released by ${by}. The switch-off level for the rest of this month is $${level}${level >= RULES.ceiling ? " (the ceiling)" : ""}.`);
  return { ok: true, message: `Restored. ${describe(next)}`, state: next };
}
