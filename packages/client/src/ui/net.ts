import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientMessage, ServerMessage, PublicPlayerInfo } from "core/protocol.js";
import type { GameEvent } from "core/game.js";

type Msg<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;
export type RoomInfo = Pick<Msg<"room_update">, "roomCode" | "hostId" | "players" | "status" | "turnTimerSeconds">;
export type GameState = Msg<"game_state">;
export type GameOver = Msg<"game_over">;
export type Phase = "starting" | "join" | "lobby" | "game" | "closed";

export interface Online {
  phase: Phase;
  /** The socket is open. */
  connected: boolean;
  reconnecting: boolean;
  reconnectFailed: boolean;
  roomCode: string;
  myId: number;
  room: RoomInfo | null;
  game: GameState | null;
  history: string[];
  lastRoll: Extract<GameEvent, { t: "roll" }> | null;
  over: GameOver | null;
  abandoned: string | null;
  closedMsg: string | null;
  error: string | null;
  notice: string | null;
  nudgedBy: string | null;
  /** serverNow - Date.now() at the last message, to read the server's clock. */
  skew: number;
}

const SESSION_KEY = "mm.session";
const MAX_RECONNECT = 10, RECONNECT_MS = 3000, OVERDUE_GRACE_MS = 1500, OVERDUE_REPEAT_MS = 6000;

export function wsUrl(): string {
  const env = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_WS_URL;
  if (env) return env;
  const h = location.hostname;
  if (h === "localhost" || h === "127.0.0.1" || h.endsWith(".local")) return "ws://localhost:8787";
  return `wss://ws.${h}`;
}
function readSession(): { roomCode: string; token: string } | null {
  try { const s = localStorage.getItem(SESSION_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
}
function writeSession(s: { roomCode: string; token: string } | null): void {
  try { if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY); } catch { /* storage unavailable: no auto-return */ }
}
export function linkRoom(): string { return (new URLSearchParams(location.search).get("room") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8); }
export function inviteLink(code: string): string { return `${location.origin}${location.pathname}?room=${code}`; }
/** Leaves for good: forgets the seat and opens a fresh room. */
export function leaveToNewRoom(): void { writeSession(null); location.href = location.pathname; }

const initial: Online = { phase: "starting", connected: false, reconnecting: false, reconnectFailed: false, roomCode: "", myId: -1, room: null, game: null, history: [], lastRoll: null, over: null, abandoned: null, closedMsg: null, error: null, notice: null, nudgedBy: null, skew: 0 };

export function useOnline(): { s: Online; send: (m: ClientMessage) => void; retry: () => void; dismissNudge: () => void } {
  const [s, setS] = useState<Online>(initial);
  const ws = useRef<WebSocket | null>(null);
  const attempts = useRef(0);
  const stopped = useRef(false);
  const rejoining = useRef(false);
  const ref = useRef(s); ref.current = s;
  const timers = useRef<{ err?: ReturnType<typeof setTimeout>; note?: ReturnType<typeof setTimeout> }>({});

  const raw = (m: ClientMessage) => { if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m)); };
  const flash = (key: "error" | "notice", text: string) => {
    setS((o) => ({ ...o, [key]: text }));
    const slot = key === "error" ? "err" : "note"; clearTimeout(timers.current[slot]);
    timers.current[slot] = setTimeout(() => setS((o) => ({ ...o, [key]: null })), 6000);
  };

  const handle = useCallback((m: ServerMessage) => {
    switch (m.type) {
      case "joined": rejoining.current = false; writeSession({ roomCode: m.roomCode, token: m.sessionToken }); setS((o) => ({ ...o, myId: m.playerId, roomCode: m.roomCode })); break;
      case "room_update": setS((o) => {
        const base = { ...o, room: m, roomCode: m.roomCode };
        if (o.myId < 0) return { ...base, phase: "join" as const };
        if (m.status === "lobby") return { ...base, phase: "lobby" as const, game: null, over: null, abandoned: null, history: [], lastRoll: null };
        return { ...base, phase: "game" as const, over: m.status === "in_progress" ? null : o.over, abandoned: m.status === "in_progress" ? null : o.abandoned };
      }); break;
      case "game_state": setS((o) => ({
        ...o, phase: "game", game: m, skew: m.serverNow - Date.now(),
        history: m.history ?? [...o.history, ...m.lines].slice(-100),
        lastRoll: [...m.events].reverse().find((e): e is Extract<GameEvent, { t: "roll" }> => e.t === "roll") ?? (m.history ? null : o.lastRoll),
        myId: m.yourId,
      })); break;
      case "game_over": setS((o) => ({ ...o, over: m, history: m.history })); break;
      case "game_abandoned": setS((o) => ({ ...o, abandoned: m.message })); break;
      case "room_closed": writeSession(null); stopped.current = true; setS((o) => ({ ...o, phase: "closed", closedMsg: m.message })); break;
      case "notice": flash("notice", m.message); break;
      case "nudged": setS((o) => ({ ...o, nudgedBy: m.fromName })); break;
      case "error":
        if (rejoining.current) { rejoining.current = false; writeSession(null); stopped.current = true; setS((o) => ({ ...o, phase: "closed", closedMsg: /closed/i.test(m.message) ? m.message : "That room is no longer there." })); }
        else if (ref.current.phase === "starting" || (ref.current.phase === "join" && ref.current.myId < 0 && /not found/i.test(m.message))) { stopped.current = true; setS((o) => ({ ...o, phase: "closed", closedMsg: m.message })); }
        else flash("error", m.message);
        break;
    }
  }, []);

  const open = useCallback((isReconnect: boolean) => {
    if (stopped.current) return;
    if (isReconnect) { attempts.current += 1; if (attempts.current > MAX_RECONNECT) { setS((o) => ({ ...o, reconnecting: false, reconnectFailed: true })); return; } setS((o) => ({ ...o, reconnecting: true })); }
    let sock: WebSocket;
    try { sock = new WebSocket(wsUrl()); } catch { setS((o) => ({ ...o, reconnectFailed: true })); return; }
    ws.current = sock;
    sock.onopen = () => {
      attempts.current = 0; setS((o) => ({ ...o, connected: true, reconnecting: false, reconnectFailed: false }));
      const saved = readSession(), link = linkRoom();
      if (saved && (!link || saved.roomCode === link)) { rejoining.current = true; raw({ type: "rejoin", roomCode: saved.roomCode, sessionToken: saved.token }); }
      else if (link) raw({ type: "view_room", roomCode: link });
      else raw({ type: "create_room" });
    };
    sock.onmessage = (ev) => { try { handle(JSON.parse(String(ev.data))); } catch { /* ignore malformed */ } };
    sock.onclose = () => {
      setS((o) => ({ ...o, connected: false }));
      if (stopped.current) return;
      setTimeout(() => open(true), RECONNECT_MS);
    };
  }, [handle]);

  useEffect(() => { stopped.current = false; open(false); return () => { stopped.current = true; ws.current?.close(); }; }, [open]);

  // If the server's next automatic step is overdue, tell it (backstop for a lost timer message).
  useEffect(() => {
    let last = 0;
    const id = setInterval(() => {
      const g = ref.current.game; if (!g || g.nextDueAt === null || ref.current.phase !== "game" || ref.current.over || ref.current.abandoned) return;
      const now = Date.now() + ref.current.skew;
      if (now - g.nextDueAt > OVERDUE_GRACE_MS && Date.now() - last > OVERDUE_REPEAT_MS) { last = Date.now(); raw({ type: "report_overdue" }); }
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const send = useCallback((m: ClientMessage) => raw(m), []);
  const retry = useCallback(() => { attempts.current = 0; setS((o) => ({ ...o, reconnectFailed: false })); open(true); }, [open]);
  const dismissNudge = useCallback(() => setS((o) => ({ ...o, nudgedBy: null })), []);
  return { s, send, retry, dismissNudge };
}

export function useNow(ms = 250): number {
  const [n, setN] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setN(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return n;
}
export const mmss = (msLeft: number): string => { const t = Math.max(0, Math.ceil(msLeft / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
export type { PublicPlayerInfo };
