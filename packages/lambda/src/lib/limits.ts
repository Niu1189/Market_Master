import { createHash } from "node:crypto";
import type { Deps } from "./deps.js";
import { HandledError } from "./errors.js";

/**
 * Per-address protections. Fixed values (no setting to change them without a deploy).
 * An address is never stored or logged: only a salted hash of it, in counters that expire after COUNTER_TTL_SECONDS.
 */
export const MAX_MESSAGE_BYTES = 4096;
export const MESSAGES_PER_CONNECTION_PER_MINUTE = 60;
export const WRONG_CODES_PER_CONNECTION = 10;
export const COUNTER_TTL_SECONDS = 2 * 24 * 60 * 60;

export interface LimitRule { name: string; max: number; windowSeconds: number; message: string }
export const Limit = {
  connections: { name: "connections", max: 30, windowSeconds: 10 * 60, message: "Too many connections from your network. Please wait a few minutes." },
  rooms: { name: "rooms", max: 30, windowSeconds: 60 * 60, message: "Too many rooms created from your network. Please try again later." },
  botGames: { name: "bot_games", max: 20, windowSeconds: 60 * 60, message: "Too many games started from your network. Please try again later." },
  wrongCodesIp: { name: "wrong_codes_ip", max: 20, windowSeconds: 60 * 60, message: "Too many wrong room codes. Please try again later." },
} as const satisfies Record<string, LimitRule>;

/** What the entry point knows about who is asking. `ipHash` is absent when no address is available (tests, local server). */
export interface ReqContext { ipHash?: string }

export async function hashIp(deps: Deps, ip: string): Promise<string> {
  const salt = await deps.getIpSalt();
  return createHash("sha256").update(`${salt}:${ip}`).digest("hex").slice(0, 24);
}

function bucketKey(rule: { name: string; windowSeconds: number }, ipHash: string): string {
  return `${rule.name}#${ipHash}#${Math.floor(Date.now() / 1000 / rule.windowSeconds)}`;
}

/** Logs a refusal (what was refused, never who). */
function logRefusal(rule: string): void { console.log(JSON.stringify({ event: "limit_refused", rule })); }

/** Counts one use against the rule for this address; refuses (HandledError) once over. No address, no limit. */
export async function takeLimit(deps: Deps, rule: LimitRule, ctx: ReqContext): Promise<void> {
  if (!ctx.ipHash) return;
  const n = await deps.bumpCounter(bucketKey(rule, ctx.ipHash), 1, COUNTER_TTL_SECONDS);
  if (n > rule.max) { logRefusal(rule.name); throw new HandledError(rule.message); }
}

/** For the connect route, which answers with a status code rather than a message. */
export async function connectionAllowed(deps: Deps, ctx: ReqContext): Promise<boolean> {
  try { await takeLimit(deps, Limit.connections, ctx); return true; } catch (e) { if (e instanceof HandledError) return false; throw e; }
}

/** Refuses a guess before it is tried if this connection or address has already guessed wrong too often. */
export async function checkWrongCodes(deps: Deps, connectionId: string, ctx: ReqContext): Promise<void> {
  const conn = await deps.bumpCounter(`wrong_codes_conn#${connectionId}`, 0, COUNTER_TTL_SECONDS);
  const ip = ctx.ipHash ? await deps.bumpCounter(bucketKey(Limit.wrongCodesIp, ctx.ipHash), 0, COUNTER_TTL_SECONDS) : 0;
  if (conn >= WRONG_CODES_PER_CONNECTION || ip >= Limit.wrongCodesIp.max) { logRefusal("wrong_codes"); throw new HandledError(Limit.wrongCodesIp.message); }
}
export async function recordWrongCode(deps: Deps, connectionId: string, ctx: ReqContext): Promise<void> {
  await deps.bumpCounter(`wrong_codes_conn#${connectionId}`, 1, COUNTER_TTL_SECONDS);
  if (ctx.ipHash) await deps.bumpCounter(bucketKey(Limit.wrongCodesIp, ctx.ipHash), 1, COUNTER_TTL_SECONDS);
}

// Messages per connection per minute. Kept in memory of the running function: a cheap brake that each warm copy applies
// on its own; the API's own request throttle is the hard limit across copies.
const seen = new Map<string, { minute: number; count: number }>();
export function messageAllowed(connectionId: string, now = Date.now()): boolean {
  const minute = Math.floor(now / 60000);
  const cur = seen.get(connectionId);
  if (!cur || cur.minute !== minute) {
    if (seen.size > 5000) seen.clear();
    seen.set(connectionId, { minute, count: 1 });
    return true;
  }
  cur.count++;
  if (cur.count > MESSAGES_PER_CONNECTION_PER_MINUTE) { if (cur.count === MESSAGES_PER_CONNECTION_PER_MINUTE + 1) logRefusal("messages_per_minute"); return false; }
  return true;
}
export function forgetConnection(connectionId: string): void { seen.delete(connectionId); }
