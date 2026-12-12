import { useEffect, useRef, useState } from "react";

export type Theme = "device" | "light" | "dark";
export type Prefs = { sound: boolean; remind: boolean; theme: Theme };
const KEY = "mm-prefs";
const DEFAULTS: Prefs = { sound: true, remind: true, theme: "device" };

function load(): Prefs {
  try { const raw = localStorage.getItem(KEY); return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : DEFAULTS; } catch { return DEFAULTS; }
}

export function applyTheme(t: Theme) {
  const el = document.documentElement;
  if (t === "device") el.removeAttribute("data-theme"); else el.setAttribute("data-theme", t);
}

export function usePrefs(): [Prefs, (p: Partial<Prefs>) => void] {
  const [prefs, setPrefs] = useState<Prefs>(load);
  useEffect(() => { applyTheme(prefs.theme); }, [prefs.theme]);
  const update = (p: Partial<Prefs>) => setPrefs((old) => {
    const next = { ...old, ...p };
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage unavailable: choices last until the page closes */ }
    return next;
  });
  return [prefs, update];
}

function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx(); const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 660; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.18); o.onended = () => void ctx.close();
  } catch { /* no audio available */ }
}

/** Plays a short tone and marks the tab title when it becomes the player's turn. */
export function useTurnCue(myTurn: boolean, prefs: Prefs) {
  const was = useRef(false);
  useEffect(() => {
    if (myTurn && !was.current) {
      if (prefs.sound) beep();
      if (prefs.remind && document.hidden) document.title = "● Your turn – Market Master";
    }
    if (!myTurn) document.title = "Market Master";
    was.current = myTurn;
  }, [myTurn, prefs.sound, prefs.remind]);
  useEffect(() => {
    const clear = () => { if (!document.hidden) document.title = "Market Master"; };
    document.addEventListener("visibilitychange", clear);
    return () => document.removeEventListener("visibilitychange", clear);
  }, []);
}
