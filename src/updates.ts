// Is there a newer Chartaurus? The desktop app asks GitHub once a day, says so
// and links to the page; it downloads and installs nothing. Off in Settings,
// and then it never asks by itself.

import { useSyncExternalStore } from "react";
import { version } from "../package.json";

export const HERE: string = version;
const REPO = "https://github.com/SenseiIssei/Chartaurus";
const ASK = "https://api.github.com/repos/SenseiIssei/Chartaurus/releases/latest";
const KEY = "pythia.updates";
const DAY = 24 * 3_600_000;
/** Not during the start, which has better things to load. */
const FIRST = 20_000;

export interface Updates {
  on: boolean;
  /** When GitHub was asked last, with or without an answer. */
  asked: number;
  /** The newest version that answer named. */
  newest: string;
  /** The version whose note was closed. */
  hidden: string;
}

const START: Updates = { on: true, asked: 0, newest: "", hidden: "" };
const SHAPE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** What was kept, whatever state it is in. */
export function cleanUpdates(v: unknown): Updates {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const ver = (x: unknown) => (typeof x === "string" && SHAPE.test(x) ? x : "");
  return { on: o.on !== false, asked: typeof o.asked === "number" && Number.isFinite(o.asked) ? o.asked : 0, newest: ver(o.newest), hidden: ver(o.hidden) };
}

/** Whether version `a` came after `b`. An unreadable one never did. */
export function isNewer(a: string, b: string): boolean {
  if (!SHAPE.test(a) || !SHAPE.test(b)) return false;
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/** The file this computer installs. */
function fileFor(agent: string): RegExp {
  return /Windows/.test(agent) ? /-setup\.exe$/ : /Mac/.test(agent) ? /\.dmg$/ : /\.(AppImage|deb|rpm)$/;
}

/**
 * The version GitHub's answer offers this computer. The page of a release is
 * there half an hour before its files, so one without the right file is "".
 */
export function offered(answer: unknown, agent: string): string {
  const r = answer as { tag_name?: unknown; assets?: unknown } | null;
  const v = typeof r?.tag_name === "string" ? r.tag_name.replace(/^v/, "") : "";
  if (!SHAPE.test(v) || !Array.isArray(r?.assets)) return "";
  const file = fileFor(agent);
  return r.assets.some((a) => file.test(String(a?.name)) && a?.state === "uploaded") ? v : "";
}

/** How long until GitHub is to be asked again. A clock that was set back does not stop it. */
export function waitFor(asked: number, now: number): number {
  const gone = now - asked;
  return gone < 0 || gone >= DAY ? 0 : DAY - gone;
}

/** The newer version, if there is one. */
export const newerThanHere = (u: Updates): string => (isNewer(u.newest, HERE) ? u.newest : "");

export const releasePage = (v: string): string => `${REPO}/releases/tag/v${v}`;

const listeners = new Set<() => void>();
let current: Updates | null = null;

export function getUpdates(): Updates {
  if (!current) {
    try {
      current = cleanUpdates(JSON.parse(localStorage.getItem(KEY) ?? "null"));
    } catch {
      current = START;
    }
  }
  return current;
}

export function setUpdates(part: Partial<Updates>): void {
  current = { ...getUpdates(), ...part };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Not kept: it holds until the window closes.
  }
  listeners.forEach((f) => f());
}

export const useUpdates = (): Updates =>
  useSyncExternalStore((f) => {
    listeners.add(f);
    return () => void listeners.delete(f);
  }, getUpdates);

/** Ask now. True when GitHub answered. */
export async function askGitHub(): Promise<boolean> {
  setUpdates({ asked: Date.now() });
  try {
    const r = await fetch(ASK, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return false;
    const v = offered(await r.json(), navigator.userAgent);
    if (v) setUpdates({ newest: v });
    return true;
  } catch {
    return false; // no internet: tomorrow is early enough
  }
}

/** Ask once a day for as long as the window is open. Returns what ends it. */
export function watchUpdates(): () => void {
  let timer = 0;
  const plan = (least: number) => {
    window.clearTimeout(timer);
    if (!getUpdates().on) return;
    timer = window.setTimeout(() => {
      if (waitFor(getUpdates().asked, Date.now()) === 0) void askGitHub();
      plan(FIRST);
    }, Math.max(least, waitFor(getUpdates().asked, Date.now())));
  };
  plan(FIRST);
  let on = getUpdates().on;
  const changed = () => {
    if (getUpdates().on !== on) {
      on = !on;
      plan(FIRST);
    }
  };
  listeners.add(changed);
  return () => {
    window.clearTimeout(timer);
    listeners.delete(changed);
  };
}
