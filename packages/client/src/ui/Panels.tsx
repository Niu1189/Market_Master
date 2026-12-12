import type { Prefs, Theme } from "./prefs";

export type PanelName = "how" | "privacy" | "settings";

const Rules = () => (<>
  <h3>The goal</h3>
  <p>Be the richest player when the game ends. Your net worth is your cash plus ₹300 for each card you own. The game ends when someone reaches Finish (they get a ₹100 bonus) or when only one player is left. If net worths tie, the player with more cards wins.</p>
  <h3>The start</h3>
  <p>Everyone starts with ₹1,000 and one card, chosen by a dice roll: 1 Start-up Stock, 2 Blue Chip Stock, 3 Commodity Stock, 4 Real Estate, 5 Corporate Bond, 6 Government Bond.</p>
  <h3>Your turn</h3>
  <p>1. If you own cards, you may sell some first. Each sale rolls a die: 1–2 pays half (₹150), 3–4 pays ₹300, 5–6 pays double (₹600).</p>
  <p>2. Roll the die and move that many squares.</p>
  <p>3. Do what the square says.</p>
  <h3>The squares</h3>
  <p>• Invest: buy cards at ₹300 each, any mix you can afford.</p>
  <p>• Boom: every card you own pays you its swing (below). Expansion pays half.</p>
  <p>• Crash: every card you own costs you its swing. Recession costs half.</p>
  <p>• Pay Day: receive ₹200. Tax: pay ₹200. Inflation: pay ₹100.</p>
  <p>• Chance: take the top card. It gives or takes cash, makes you miss your next turn, or (Charity) costs ₹50 and moves you 3 squares on.</p>
  <p>• Start and Boring: nothing happens.</p>
  <h3>Swing of each card</h3>
  <p>Start-up Stock ₹600 · Blue Chip Stock ₹500 · Commodity Stock ₹400 · Real Estate ₹300 · Corporate Bond ₹200 · Government Bond ₹100.</p>
  <h3>Short of cash?</h3>
  <p>If you owe more than you have, you must sell cards, your choice of which, at the dice prices, until you can pay. If you are out of cards and still short, you are bankrupt and out of the game.</p>
  <h3>Time and waiting</h3>
  <p>Each turn has a clock set by the host. Rolling has its own 15 seconds. If time runs out, the game plays safely for you. Anyone can nudge a slow player after a while, and on your own turn you can pause the clock for 3 minutes, twice a game. A player who leaves is played automatically.</p>
</>);

export const PrivacyText = () => (<>
  <h3>What we keep</h3>
  <p>The name you type to join a room, and the moves of the game, only while the room exists. A room is deleted automatically 6 hours after its last move.</p>
  <h3>What we don't</h3>
  <p>No accounts, no email addresses, no ads, no analytics and no tracking cookies.</p>
  <h3>On your device</h3>
  <p>Your browser remembers your seat so you can return to a game in progress, and your sound and theme choices. These stay on your device.</p>
  <h3>Your network address</h3>
  <p>To stop abuse, the server counts requests by a scrambled form of your network address (a salted hash). The real address is never stored or written to logs, and the counts are deleted after 2 days.</p>
  <h3>Questions</h3>
  <p>Write to <a href="mailto:sardesai.nivedita@gmail.com">sardesai.nivedita@gmail.com</a>.</p>
</>);

function Switch({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) {
  return <label className="row"><span className="grow">{label}</span>
    <input type="checkbox" role="switch" checked={on} onChange={(e) => set(e.target.checked)} /></label>;
}

export function Panel({ name, prefs, setPrefs, open, close }: { name: PanelName; prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void; open: (n: PanelName) => void; close: () => void }) {
  const title = name === "how" ? "How to play" : name === "privacy" ? "Privacy" : "Settings";
  return (
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="sheet info" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {name === "how" && <Rules />}
        {name === "privacy" && <PrivacyText />}
        {name === "settings" && <>
          <Switch label="Sound" on={prefs.sound} set={(sound) => setPrefs({ sound })} />
          <Switch label="Remind me when it is my turn" on={prefs.remind} set={(remind) => setPrefs({ remind })} />
          <h3>Theme</h3>
          <div className="seg" role="radiogroup" aria-label="Theme">
            {(["device", "light", "dark"] as Theme[]).map((t) => (
              <button key={t} role="radio" aria-checked={prefs.theme === t} className={prefs.theme === t ? "on" : ""} onClick={() => setPrefs({ theme: t })}>{t[0].toUpperCase() + t.slice(1)}</button>))}
          </div>
          <h3>About</h3>
          <p>Market Master is the online edition of the Market Master board game. <button className="link inline" onClick={() => open("privacy")}>Privacy</button> · <button className="link inline" onClick={() => open("how")}>How to play</button></p>
        </>}
        <div className="actions"><button className="primary big" onClick={close} autoFocus>Close</button></div>
      </div>
    </div>
  );
}
