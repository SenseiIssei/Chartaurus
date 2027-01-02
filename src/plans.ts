// The four roles at fixed times (docs/AI.md, "At fixed times"): which question,
// when, and what came of it the last time. planWatch.ts asks. Plans stay on this
// device and out of the backup, so that two computers never pay for the same one.

import { useSyncExternalStore } from "react";
import { ROLE_DAYS, type RoleDays } from "./roles";
import { parseMarketKey } from "./trading/feeds";

export const OFTEN = ["hour", "day", "work", "week"] as const;
export type Often = (typeof OFTEN)[number];
/** Each fits whole candles of one or four hours, which end at these times everywhere. */
export const HOURS = [1, 2, 4, 8, 12] as const;

export interface PlanLast {
  at: number;
  /** The answers, by their numbers in the record: one for each market. */
  entries: number[];
  /** Why there is none, or not one for each market. */
  error?: string;
}

export interface Plan {
  id: string;
  on: boolean;
  /** Asks what this team asks by then (teams.ts), instead of what stands below; "" for none. */
  team: string;
  market: string;
  days: RoleDays;
  provider: string;
  model: string;
  /** One of the user's own; 0 for none. */
  script: number;
  often: Often;
  /** For several times a day: every so many hours, on the world clock as candles are. */
  hours: number;
  /** For once a week; 0 is Sunday. */
  weekday: number;
  /** Minutes after midnight, on this computer's clock. */
  at: number;
  /** Counts from here on. */
  since: number;
  /** The newest time that is dealt with. Written down before the question goes out, so that nothing is paid for twice. */
  ran: number;
  /** The prices could not be read: when to try again. */
  wait?: { until: number; tries: number };
  /** In a row. */
  fails: number;
  last?: PlanLast;
}

export interface Plans {
  plans: Plan[];
  /** A notification of this device when an answer is there. */
  tell: boolean;
}

const HOUR = 3_600_000;
export const MAX_PLANS = 5;
/** Nobody is looking, so a plan that only fails ends itself. */
export const MAX_FAILS = 3;
/** Later than this a time is not made up for. */
export const LATE = 6 * HOUR;
/** With the next time so near: long enough for three tries. */
const LATE_HOURS = HOUR / 2;
export const lateBy = (p: Pick<Plan, "often">) => (p.often === "hour" ? LATE_HOURS : LATE);

const KEY = "pythia.roles.plans";
const CHANGED = "pythia:plans";

const num = (v: unknown, lo: number, hi: number, usual: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : usual);

function cleanLast(v: unknown): PlanLast | undefined {
  const o = v as Record<string, unknown> | null | undefined;
  if (!o || typeof o.at !== "number" || !Number.isFinite(o.at)) return undefined;
  // 0.14.0 kept a single one.
  const entries = (Array.isArray(o.entries) ? o.entries : [o.entry]).filter((n): n is number => typeof n === "number").slice(0, 10);
  return { at: o.at, entries, ...((typeof o.error === "string" || !entries.length) && { error: String(o.error ?? "").slice(0, 400) }) };
}

/** What was kept. A plan that cannot be read fully is left out: it would cost money. */
export function cleanPlans(raw: unknown): Plans {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const plans: Plan[] = [];
  for (const p of (Array.isArray(r.plans) ? r.plans : []) as (Record<string, unknown> | null)[]) {
    if (!p || typeof p.id !== "string" || typeof p.market !== "string" || !parseMarketKey(p.market) || typeof p.provider !== "string") continue;
    if (!ROLE_DAYS.includes(p.days as RoleDays) || !OFTEN.includes(p.often as Often) || typeof p.at !== "number" || typeof p.since !== "number") continue;
    if (p.often === "hour" && !HOURS.includes(p.hours as (typeof HOURS)[number])) continue;
    const w = p.wait as Record<string, unknown> | undefined;
    plans.push({
      id: p.id,
      on: p.on === true,
      team: typeof p.team === "string" ? p.team : "",
      market: p.market,
      days: p.days as RoleDays,
      provider: p.provider,
      model: typeof p.model === "string" ? p.model : "",
      script: num(p.script, 0, Number.MAX_SAFE_INTEGER, 0),
      often: p.often as Often,
      hours: p.often === "hour" ? (p.hours as number) : 4,
      weekday: Math.round(num(p.weekday, 0, 6, 1)),
      at: Math.round(num(p.at, 0, 1439, 480)),
      since: p.since,
      ran: num(p.ran, 0, Number.MAX_SAFE_INTEGER, 0),
      ...(typeof w?.until === "number" && typeof w.tries === "number" && { wait: { until: w.until, tries: w.tries } }),
      fails: num(p.fails, 0, MAX_FAILS, 0),
      last: cleanLast(p.last),
    });
  }
  return { plans: plans.slice(0, MAX_PLANS), tell: r.tell !== false };
}

// ── when ──

export type When = Pick<Plan, "often" | "hours" | "weekday" | "at">;

/** The plan's time on the day `offset` days from `now`, if it has one there; for hours, the time `offset` times from now. */
function slot(p: When, now: number, offset: number): number | null {
  if (p.often === "hour") return (Math.floor(now / (p.hours * HOUR)) + offset) * p.hours * HOUR;
  const n = new Date(now);
  const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset, Math.floor(p.at / 60), p.at % 60);
  const w = d.getDay();
  if (p.often === "week" ? w !== p.weekday : p.often === "work" && (w === 0 || w === 6)) return null;
  return d.getTime();
}

export function nextTime(p: When, now: number): number {
  for (let i = 0; i < 9; i++) {
    const s = slot(p, now, i);
    if (s != null && s > now) return s;
  }
  return Infinity;
}

/** The newest time that came and is not dealt with yet. */
export function dueTime(p: Plan, now: number): number | null {
  for (let i = 0; i > -8; i--) {
    const s = slot(p, now, i);
    if (s != null && s <= now) return s > Math.max(p.since, p.ran) ? s : null;
  }
  return null;
}

/** When there is something to do for this plan next. */
export function wakeTime(p: Plan, now: number): number {
  if (!p.on) return Infinity;
  return dueTime(p, now) != null ? Math.max(now, p.wait?.until ?? 0) : nextTime(p, now);
}

/** How often a month, for the price. */
export const aMonth = (p: Pick<Plan, "often" | "hours">): number => (p.often === "hour" ? (30.4 * 24) / p.hours : { day: 30.4, work: 21.7, week: 4.35 }[p.often]);

// ── kept ──

let state: Plans | null = null;
let working: { id: string; stop: () => void } | null = null;
const listeners = new Set<() => void>();

export function getPlans(): Plans {
  if (!state) {
    try {
      state = cleanPlans(JSON.parse(localStorage.getItem(KEY) ?? "null"));
    } catch {
      state = cleanPlans(null);
    }
  }
  return state;
}

function keep(next: Plans): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    return false;
  }
  state = next;
  listeners.forEach((f) => f());
  // For startPlans, which loads what asks.
  window.dispatchEvent(new Event(CHANGED));
  return true;
}

export function onPlans(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}

export const usePlans = (): Plans => useSyncExternalStore(onPlans, getPlans, getPlans);

/** The plan whose question is being worked on. */
export const planAtWork = () => working;
export const usePlanAtWork = () => useSyncExternalStore(onPlans, planAtWork, planAtWork);
export function setPlanAtWork(w: typeof working): void {
  working = w;
  listeners.forEach((f) => f());
}

/** What makes a plan: two alike would ask the same thing at the same time. */
type Wanted = Pick<Plan, "team" | "market" | "days" | "provider" | "model" | "script" | "often" | "hours" | "weekday" | "at">;
export const samePlan = (a: Wanted, b: Wanted) =>
  a.often === b.often &&
  (a.often === "hour" ? a.hours === b.hours : a.at === b.at) &&
  (a.often !== "week" || a.weekday === b.weekday) &&
  a.team === b.team &&
  (!!a.team || (a.market === b.market && a.days === b.days && a.provider === b.provider && a.model === b.model && a.script === b.script));

let made = 0;
/** False when this device has no room for it, there are enough, or this one is there. */
export function addPlan(p: Wanted, now = Date.now()): boolean {
  const s = getPlans();
  if (s.plans.length >= MAX_PLANS || s.plans.some((x) => samePlan(x, p))) return false;
  return keep({ ...s, plans: [...s.plans, { ...p, id: `${now.toString(36)}${(made++).toString(36)}`, on: true, since: now, ran: 0, fails: 0 }] });
}

/** False when it could not be written down, or the plan is gone. */
export function changePlan(id: string, part: Partial<Plan>): boolean {
  const s = getPlans();
  return s.plans.some((p) => p.id === id) && keep({ ...s, plans: s.plans.map((p) => (p.id === id ? { ...p, ...part } : p)) });
}

/** Switched on again it starts anew: nothing from before is made up for. */
export const switchPlan = (id: string, on: boolean, now = Date.now()) => changePlan(id, on ? { on, since: now, fails: 0, wait: undefined } : { on, wait: undefined });
export const removePlan = (id: string) => keep({ ...getPlans(), plans: getPlans().plans.filter((p) => p.id !== id) });
/** Before a team goes. */
export const removePlansOf = (team: string) => keep({ ...getPlans(), plans: getPlans().plans.filter((p) => p.team !== team) });
export const setTell = (tell: boolean) => keep({ ...getPlans(), tell });
