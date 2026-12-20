import { useEffect, useState } from "react";
import { ASSETS, ASSET_NAMES, PLAYERS_MAX, PLAYERS_MIN, PRICE, Asset } from "core/data.js";
import { NAME_MAX_LENGTH, TURN_TIMER_OPTIONS, ROLL_TIMER_SECONDS } from "core/protocol.js";
import type { ClientMessage, Level, SeatState } from "core/protocol.js";
import { Board } from "./Board";
import { ASSET_SHORT, inr } from "./names";
import { Token } from "./Token";
import lobbyArt from "../assets/lobby-art.png";
import markImg from "../assets/mark.png";
import { Panel, PanelName } from "./Panels";
import { usePrefs, useTurnCue } from "./prefs";
import { GameState, GameOver, Online, RoomInfo, inviteLink, leaveToNewRoom, linkRoom, mmss, useNow, useOnline } from "./net";

type Send = (m: ClientMessage) => void;
const LEVELS: Level[] = ["easy", "medium", "hard"];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const TIMER_LABEL: Record<number, string> = { 30: "Quick · 30 s", 50: "Normal · 50 s", 75: "Extended · 75 s", 180: "Relaxed · 3 min" };

export default function App() {
  const { s, send, retry, dismissNudge } = useOnline();
  const inGame = s.phase === "game";
  const [leaving, setLeaving] = useState(false);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [prefs, setPrefs] = usePrefs();
  useTurnCue(inGame && !!s.game?.question && !s.over, prefs);
  return (
    <div className="app">
      <header className="bar"><img className="mark" src={markImg} width={32} height={32} alt="" />
        <h1>Market Master</h1><span className="sp" />
        {(s.phase === "lobby" || s.phase === "join" || inGame) && <button className="link" onClick={() => (inGame && !s.over ? setLeaving(true) : leaveToNewRoom())}>{inGame ? "Quit" : "Leave"}</button>}
        <button className="icon" aria-label="How to play" onClick={() => setPanel("how")}>?</button>
        <button className="icon" aria-label="Settings" onClick={() => setPanel("settings")}>⚙</button></header>
      {s.reconnectFailed ? <div className="banner bad" role="alert">Couldn't reconnect. <button className="link" onClick={retry}>Try again</button></div>
        : s.reconnecting ? <div className="banner" role="status">Reconnecting…</div> : null}
      {s.error && <div className="banner bad" role="alert">{s.error}</div>}
      {s.notice && <div className="banner" role="status">{s.notice}</div>}
      {s.phase === "starting" && <main className="lobby"><p className="card muted">{s.connected ? "Setting up your room…" : "Connecting…"}</p></main>}
      {s.phase === "closed" && <Closed msg={s.closedMsg ?? "This room is closed."} />}
      {s.phase === "join" && s.room && <Join s={s} send={send} />}
      {s.phase === "lobby" && s.room && <Lobby s={s} room={s.room} send={send} />}
      {inGame && s.game && <GameScreen s={s} g={s.game} send={send} dismissNudge={dismissNudge} />}
      {leaving && <div className="scrim"><div className="sheet" role="dialog" aria-label="Quit"><h2>Quit this game?</h2><p>The game carries on and your moves are played automatically. You can come back with the same link.</p>
        <div className="actions"><button className="ghost big" onClick={() => setLeaving(false)}>Stay</button><button className="primary big" onClick={leaveToNewRoom}>Quit</button></div></div></div>}
      {panel && <Panel name={panel} prefs={prefs} setPrefs={setPrefs} open={setPanel} close={() => setPanel(null)} />}
      <footer className="foot"><button className="link" onClick={() => setPanel("how")}>How to play</button><a className="link" href="/privacy.html" target="_blank" rel="noopener">Privacy</a></footer>
    </div>
  );
}

function Closed({ msg }: { msg: string }) {
  return <main className="lobby"><section className="card"><h2>{msg}</h2><button className="primary big wide" onClick={leaveToNewRoom}>Start a new room</button></section></main>;
}

function Seats({ room, myId, me, children }: { room: RoomInfo; myId: number; me?: Online; children?: (p: RoomInfo["players"][number]) => React.ReactNode }) {
  return <>{room.players.map((p) => (
    <div className="seat" key={p.id}><Token seat={p.id} size={40} bot={p.isBot} />
      <div className="grow"><b>{p.name || (p.id === myId ? "Type your name" : "…")}{!p.isBot && !p.connected && <span className="tag-away"> · away</span>}</b>
        <div className="muted">{p.id === room.hostId ? (p.id === myId ? "You · Host" : "Host") : p.id === myId ? "You" : p.isBot ? `Computer player · ${p.level ?? "medium"}` : "Guest"}</div></div>
      {(() => { const c = children?.(p); return c ? <div className="ctl">{c}</div> : null; })()}</div>))}{void me}</>;
}

function Join({ s, send }: { s: Online; send: Send }) {
  const room = s.room!; const [name, setName] = useState("");
  const started = room.status !== "lobby";
  return (
    <main className="lobby">
      <LobbyArt />
      <section className="card"><div className="muted">Room code</div><div className="code">{room.roomCode}</div></section>
      {started ? <section className="card"><h2>That game has already started.</h2><button className="primary big wide" onClick={leaveToNewRoom}>Start a new room</button></section>
        : !room.players.some((p) => p.isBot) ? <section className="card"><h2>Every seat in this room is taken.</h2><button className="primary big wide" onClick={leaveToNewRoom}>Start a new room</button></section>
        : <section className="card"><h2>Join this room</h2><form className="row" onSubmit={(e) => { e.preventDefault(); if (name.trim()) send({ type: "join_room", roomCode: room.roomCode, name }); }}>
          <input aria-label="Your name" placeholder="Your name" maxLength={NAME_MAX_LENGTH} value={name} onChange={(e) => setName(e.target.value)} /><button className="primary" disabled={!name.trim()}>Join</button></form></section>}
      <section className="card"><h2>Players ({room.players.length})</h2><Seats room={room} myId={-1} /></section>
      <section className="card row between"><b>Turn timer</b><span className="muted">{TIMER_LABEL[room.turnTimerSeconds]}</span></section>
    </main>
  );
}

function LobbyArt() {
  return <img className="lobby-art" src={lobbyArt} width={640} height={427} alt="Market Master: a board with a colourful wheel at the centre" />;
}

function Lobby({ s, room, send }: { s: Online; room: RoomInfo; send: Send }) {
  const isHost = s.myId === room.hostId; const me = room.players.find((p) => p.id === s.myId);
  const [name, setName] = useState(me?.name ?? ""); const [code, setCode] = useState(""); const [copied, setCopied] = useState(false); const [open, setOpen] = useState(false);
  useEffect(() => { if (me && me.name && !name) setName(me.name); }, [me?.name]); // eslint-disable-line
  const commitName = () => { const n = name.trim(); if (n && n !== me?.name) send({ type: "set_my_name", name: n }); };
  const copy = async () => { try { await navigator.clipboard.writeText(inviteLink(room.roomCode)); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } };
  const host = room.players.find((p) => p.id === room.hostId);
  const ready = room.players.length >= PLAYERS_MIN && room.players.every((p) => p.name.trim()) && !!me?.name.trim();
  const alone = room.players.filter((p) => !p.isBot).length === 1;
  const humans = room.players.filter((p) => !p.isBot).length;
  return (
    <main className="lobby">
      <LobbyArt />
      <section className="card"><div className="muted">Room code</div><div className="code">{room.roomCode}</div>
        {isHost && <button className="ghost wide" onClick={copy}>{copied ? "Copied" : "Copy invite link"}</button>}</section>
      {isHost && alone && <section className="card"><h2>Join with a code</h2><form className="row" onSubmit={(e) => { e.preventDefault(); const c = code.trim().toUpperCase(); if (c) { const u = new URL(location.href); u.searchParams.set("room", c); location.href = u.toString(); } }}>
        <input aria-label="Room code" placeholder="Enter code" value={code} maxLength={8} onChange={(e) => setCode(e.target.value)} /><button className="primary" disabled={!code.trim()}>Join</button></form></section>}
      <section className="card"><h2>Players ({room.players.length})</h2>
        <label className="field">Your name<input maxLength={NAME_MAX_LENGTH} value={name} placeholder="Type your name" onChange={(e) => setName(e.target.value)} onBlur={commitName} onKeyDown={(e) => { if (e.key === "Enter") commitName(); }} /></label>
        <Seats room={room} myId={s.myId}>{(p) => p.id === s.myId ? null : isHost ? (
          <>{p.isBot && <select aria-label={`Level of ${p.name}`} value={p.level ?? "medium"} onChange={(e) => send({ type: "change_bot_level", targetPlayerId: p.id, level: e.target.value as Level })}>{LEVELS.map((l) => <option key={l} value={l}>{cap(l)}</option>)}</select>}
            {!p.isBot && <button className="ghost" aria-label={`Remove ${p.name}`} onClick={() => send({ type: "remove_player", targetPlayerId: p.id })}>Remove</button>}</>) : null}</Seats>
        {isHost ? <div className="count" role="radiogroup" aria-label="Number of players">
          <span className="muted">Players in the game</span>
          <div className="seg">{Array.from({ length: PLAYERS_MAX - PLAYERS_MIN + 1 }, (_, i) => PLAYERS_MIN + i).map((n) => (
            <button key={n} role="radio" aria-checked={room.players.length === n} className={room.players.length === n ? "on" : ""} disabled={n < humans}
              onClick={() => send({ type: "update_settings", playerCount: n })}>{n}</button>))}</div>
          <p className="muted small">Friends who join take a computer player's seat. Any seat left over is played by the computer.</p></div> : null}</section>
      <section className="card">{isHost ? (<>
        <button className="plain row between" aria-expanded={open} onClick={() => setOpen(!open)}><b>{open ? "Turn timer" : "More settings: turn timer"}</b><span className="muted">{TIMER_LABEL[room.turnTimerSeconds]} {open ? "▾" : "▸"}</span></button>
        {open && <div className="opts" role="radiogroup" aria-label="Turn timer">{TURN_TIMER_OPTIONS.map((t) => <label key={t} className="opt"><input type="radio" name="timer" checked={room.turnTimerSeconds === t} onChange={() => send({ type: "update_settings", turnTimerSeconds: t })} />{TIMER_LABEL[t]}{t === 50 ? "  (standard)" : ""}</label>)}
          <p className="muted">The dice roll always gets {ROLL_TIMER_SECONDS} s, whatever you choose.</p></div>}</>)
        : <div className="row between"><b>Turn timer</b><span className="muted">{TIMER_LABEL[room.turnTimerSeconds]}</span></div>}</section>
      {isHost ? <><button className="primary big start" disabled={!ready} onClick={() => { commitName(); send({ type: "start_game" }); }}>Start game</button>
        {!ready && <p className="note center">{!me?.name.trim() ? "Type your name to start." : `Need ${PLAYERS_MIN} to ${PLAYERS_MAX} players with names.`}</p>}</>
        : <button className="big start" disabled>Waiting for {host?.name || "the host"} to start</button>}
    </main>
  );
}

function GameScreen({ s, g, send, dismissNudge }: { s: Online; g: GameState; send: Send; dismissNudge: () => void }) {
  const now = useNow(); const srv = now + s.skew;
  const [tab, setTab] = useState<"Board" | "My portfolio" | "Players" | "History">("Board");
  const [sheet, setSheet] = useState<"sell" | null>(null);
  const me = g.players[g.yourId]; const q = g.question; const w = g.waiting;
  const names = g.players.map((p) => p.name); void names;
  const hist = [...s.history].reverse();
  const ranked = [...g.players].sort((a, b) => (a.out ? -1 : b.netWorth) - (b.out ? -1 : a.netWorth));
  const over = !!s.over || !!s.abandoned;
  const target = w ? g.players[w.playerId] : null;
  const paused = (q?.pausedUntil ?? w?.pausedUntil ?? 0) > srv;
  const deadline = q?.deadline ?? w?.deadline ?? null; const pausedUntil = q?.pausedUntil ?? w?.pausedUntil ?? null;
  const clock = deadline === null ? "" : paused ? mmss(deadline - (pausedUntil as number)) : mmss(deadline - srv);
  const status = over ? "Game over" : q ? (q.kind === "presell" ? "Your turn" : q.kind === "buy" ? "Invest: choose cards" : "Sell to pay") : target ? `Waiting for ${target.name}` : "Starting…";
  const sub = over ? "" : q ? (q.kind === "presell" ? "Roll, or sell first" : "") : target ? (!target.isBot && !target.connected ? `${target.name} is away · plays automatically` : paused ? "Paused" : target.isBot ? "Computer player" : s.lastRoll ? `${names[s.lastRoll.seat]} rolled ${s.lastRoll.die}` : "") : "";
  const answer = (value: unknown) => { setSheet(null); send({ type: "answer", turnSeq: q!.turnSeq, value }); };
  const nudgeAt = w?.nudgeAvailableAt ?? null;

  return (
    <main className="game">
      {s.nudgedBy && q && <button className="banner nudge" onClick={dismissNudge}>{s.nudgedBy} nudged you. It's your turn.</button>}
      <div className="strip card"><div><b className="big2">{status}</b><div className="muted">{sub}</div></div>
        <div className="right"><b className="big2">{inr(me.netWorth)}</b><div className="muted">{clock ? <span role="timer" aria-live="off">{clock}</span> : `cash ${inr(me.cash)}`}</div></div></div>
      {paused && !q && <div className="banner" role="status">Paused, back soon.</div>}
      <div className="cols">
        <section className={"panel" + (tab === "Board" ? " show" : "")}>
          <Board players={g.players} current={g.currentId ?? -1} />
          <div className="where">{g.players.map((p) => <span key={p.id} className={"chip" + (p.out ? " out" : "")}><Token seat={p.id} size={24} bot={p.isBot} />{p.name}{p.id === g.yourId ? " · You" : ""}{!p.isBot && !p.connected && <span className="tag-away"> · away</span>}</span>)}</div>
        </section>
        <section className={"panel" + (tab === "My portfolio" ? " show" : "")}>
          <h2>My portfolio</h2>
          {me.cards.length === 0 ? <p className="muted">You hold no cards. Land on an Invest square to buy.</p> : (
            <ul className="cards">{me.cards.map((c, i) => <li key={i}><b>{ASSET_SHORT[c]}</b><span>Value {inr(PRICE)} · Boom/Crash swing {inr(ASSETS[c].swing)}</span></li>)}</ul>)}
          <h2>History</h2><Log hist={hist} />
        </section>
        <section className={"panel" + (tab === "Players" ? " show" : "")}>
          <h2>Players</h2>
          <ol className="players">{ranked.map((p) => <li key={p.id} className={p.id === g.yourId ? "me" : ""}><Token seat={p.id} size={34} bot={p.isBot} />
            <div className="grow"><b>{p.name}{p.id === g.yourId ? " · You" : ""}{p.out ? " · out" : ""}{!p.isBot && !p.connected && <span className="tag-away"> · away</span>}</b><div className="muted">Cash {inr(p.cash)} · {p.cards.length} {p.cards.length === 1 ? "card" : "cards"} · square {p.pos}</div><div className="muted">{p.cards.map((c) => ASSET_SHORT[c]).join(", ") || "No cards"}</div></div><b>{p.out ? "–" : inr(p.netWorth)}</b></li>)}</ol>
        </section>
        <section className={"panel hist" + (tab === "History" ? " show" : "")}><h2>History</h2><Log hist={hist} /></section>
      </div>
      {!over && q && <div className="actions"><button className="ghost big" disabled={!(q.kind === "presell" && me.cards.length)} onClick={() => setSheet("sell")}>Sell</button>
        <button className="primary big" disabled={q.kind !== "presell"} onClick={() => answer([])}>Roll</button></div>}
      {!over && q && !paused && q.pausesLeft > 0 && <div className="actions tight"><button className="ghost" onClick={() => send({ type: "pause_turn" })}>Pause clock · {q.pausesLeft} left</button></div>}
      {!over && !q && nudgeAt !== null && target && <div className="actions"><button className="ghost big" disabled={srv < nudgeAt} onClick={() => send({ type: "nudge" })}>{srv < nudgeAt ? `Nudge available in ${mmss(nudgeAt - srv)}` : `Nudge ${target.name}`}</button></div>}
      <nav className="tabs" role="tablist">{(["Board", "My portfolio", "Players", "History"] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t}</button>)}</nav>

      {sheet === "sell" && q?.kind === "presell" && <SellSheet title="Sell before you roll" intro="Each sale is decided by a die: 1–2 half, 3–4 full, 5–6 double." cards={me.cards} cta="Sell and roll" onCancel={() => setSheet(null)} onDone={(idx) => answer(idx)} multi />}
      {q?.kind === "buy" && <BuySheet cash={me.cash} max={q.maxCards ?? 0} onDone={(a) => answer(a)} />}
      {q?.kind === "pickSale" && <SellSheet title="Sell to pay" intro={`You are ${inr(q.shortfall ?? 0)} short. Choose a card to sell; a die decides the price. If you cannot cover it you are out of the game.`} cards={me.cards} cta="Sell this card" onDone={(idx) => answer(idx[0])} />}
      {over && <Results s={s} g={g} send={send} />}
    </main>
  );
}

function Log({ hist }: { hist: string[] }) { return <ul className="log">{hist.slice(0, 80).map((l, i) => <li key={i}>{l}</li>)}</ul>; }

function SellSheet({ title, intro, cards, onDone, onCancel, cta, multi }: { title: string; intro: string; cards: Asset[]; cta: string; multi?: boolean; onCancel?: () => void; onDone: (idx: number[]) => void }) {
  const [sel, setSel] = useState<number[]>([]);
  const toggle = (i: number) => setSel((x) => (multi ? (x.includes(i) ? x.filter((k) => k !== i) : [...x, i]) : [i]));
  return (
    <div className="scrim"><div className="sheet" role="dialog" aria-label={title}><h2>{title}</h2><p>{intro}</p>
      <ul className="pick">{cards.map((c, i) => <li key={i}><button className={sel.includes(i) ? "on" : ""} aria-pressed={sel.includes(i)} onClick={() => toggle(i)}><b>{ASSET_SHORT[c]}</b><span>worth {inr(PRICE)}</span></button></li>)}</ul>
      <div className="actions">{onCancel && <button className="ghost big" onClick={onCancel}>Back</button>}<button className="primary big" disabled={!sel.length} onClick={() => onDone(sel)}>{cta}{multi && sel.length ? ` (${sel.length})` : ""}</button></div></div></div>
  );
}

function BuySheet({ cash, max, onDone }: { cash: number; max: number; onDone: (a: Asset[]) => void }) {
  const [q, setQ] = useState<Record<string, number>>({});
  const total = Object.values(q).reduce((a, b) => a + b, 0);
  const set = (a: Asset, d: number) => setQ((s) => { const v = Math.max(0, (s[a] ?? 0) + d); return total + d > max || v < 0 ? s : { ...s, [a]: v }; });
  return (
    <div className="scrim"><div className="sheet" role="dialog" aria-label="Invest"><h2>Invest</h2>
      <p>Each card costs {inr(PRICE)}. You have {inr(cash)}, so up to {max} card{max === 1 ? "" : "s"}. After buying: {inr(cash - total * PRICE)}.</p>
      <ul className="buy">{ASSET_NAMES.map((a) => <li key={a}><div className="grow"><b>{ASSET_SHORT[a]}</b><div className="muted">Boom/Crash swing {inr(ASSETS[a].swing)} · risk {ASSETS[a].risk} · reward {ASSETS[a].reward}</div></div>
        <button className="step" aria-label={`Fewer ${ASSET_SHORT[a]}`} onClick={() => set(a, -1)}>−</button><b className="qty">{q[a] ?? 0}</b><button className="step" aria-label={`More ${ASSET_SHORT[a]}`} onClick={() => set(a, 1)}>+</button></li>)}</ul>
      <div className="actions"><button className="ghost big" onClick={() => onDone([])}>Skip</button>
        <button className="primary big" disabled={!total} onClick={() => onDone(ASSET_NAMES.flatMap((a) => Array(q[a] ?? 0).fill(a)))}>Buy {total || ""}</button></div></div></div>
  );
}

function Results({ s, g, send }: { s: Online; g: GameState; send: Send }) {
  const o: GameOver | null = s.over; const isHost = s.room?.hostId === g.yourId;
  const host = g.players[s.room?.hostId ?? 0];
  const names = o ? o.winners.map((x) => g.players[x]?.name).join(" and ") : "";
  return (
    <div className="scrim"><div className="sheet" role="dialog" aria-label="Results">
      {o ? <><h2>{o.shared ? `Shared win: ${names}` : `${names} wins`}</h2>
        <p>{o.finisher !== null ? `${g.players[o.finisher]?.name} reached Finish (+${inr(100)}).` : "Last player standing."}</p>
        <ol className="players">{o.standings.map((p) => <li key={p.id} className={o.winners.includes(p.id) ? "me" : ""}><Token seat={p.id} size={34} bot={g.players[p.id]?.isBot} /><div className="grow"><b>{p.name}{o.winners.includes(p.id) ? " · winner" : ""}</b><div className="muted">Cash {inr(p.cash)} · {p.cardCount} {p.cardCount === 1 ? "card" : "cards"}</div></div><b>{p.out ? "Out" : inr(p.netWorth)}</b></li>)}</ol></>
        : <><h2>{s.abandoned}</h2></>}
      {isHost ? <div className="actions"><button className="ghost big" onClick={() => send({ type: "back_to_lobby" })}>Back to lobby</button><button className="primary big" onClick={() => send({ type: "play_again" })}>Play again</button></div>
        : <p className="muted">Waiting for {host?.name ?? "the host"} to choose what's next.</p>}
      <div className="actions tight"><button className="ghost" onClick={leaveToNewRoom}>Leave</button></div></div></div>
  );
}
void linkRoom;
