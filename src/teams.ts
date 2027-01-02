// Teams of the four roles (docs/AI.md, "Teams"): a few markets, a provider, and
// what each role looks at, under one name. A team asks each of its markets on its
// own, so that no answer leans on another. It gives opinions, as the roles do.

import { useSyncExternalStore } from "react";
import { ROLE_DAYS, cleanSetup, type RoleDays, type RolesSetup } from "./roles";
import { parseMarketKey } from "./trading/feeds";

export interface Team {
  id: string;
  name: string;
  /** At least one. */
  markets: string[];
  days: RoleDays;
  provider: string;
  model: string;
  /** One of the user's own; 0 for none. */
  script: number;
  setup: RolesSetup;
}

export const MAX_TEAMS = 6;
/** Each one is a question of its own, and costs as much. */
export const MAX_MARKETS = 5;
export const MAX_NAME = 40;

const KEY = "pythia.roles.teams";

/** What was kept. A team that cannot be read fully is left out: it would cost money. */
export function cleanTeams(raw: unknown): Team[] {
  const teams: Team[] = [];
  for (const t of (Array.isArray(raw) ? raw : []) as (Record<string, unknown> | null)[]) {
    if (!t || typeof t.id !== "string" || !t.id || teams.some((x) => x.id === t.id) || typeof t.provider !== "string" || !ROLE_DAYS.includes(t.days as RoleDays)) continue;
    const markets = (Array.isArray(t.markets) ? t.markets : []).filter((m): m is string => typeof m === "string" && !!parseMarketKey(m));
    if (!markets.length) continue;
    teams.push({
      id: t.id.slice(0, 40),
      name: typeof t.name === "string" ? t.name.slice(0, MAX_NAME) : "",
      markets: [...new Set(markets)].slice(0, MAX_MARKETS),
      days: t.days as RoleDays,
      provider: t.provider,
      model: typeof t.model === "string" ? t.model : "",
      script: typeof t.script === "number" && Number.isSafeInteger(t.script) && t.script > 0 ? t.script : 0,
      setup: cleanSetup(t.setup),
    });
  }
  return teams.slice(0, MAX_TEAMS);
}

let state: Team[] | null = null;
const listeners = new Set<() => void>();

export function getTeams(): Team[] {
  if (!state) {
    try {
      state = cleanTeams(JSON.parse(localStorage.getItem(KEY) ?? "null"));
    } catch {
      state = [];
    }
  }
  return state;
}

function keep(next: Team[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    return false;
  }
  state = next;
  listeners.forEach((f) => f());
  return true;
}

const onTeams = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
export const useTeams = (): Team[] => useSyncExternalStore(onTeams, getTeams, getTeams);

/** Its id; "" when this device has no room for it or there are enough. */
export function addTeam(t: Omit<Team, "id">, now = Date.now()): string {
  const all = getTeams();
  // The record keeps the id, so one that was deleted does not come back.
  const id = `${now.toString(36)}${all.length}`;
  return all.length < MAX_TEAMS && keep([...all, { ...t, id }]) ? id : "";
}

/** False when it could not be written down, or the team is gone. */
export function changeTeam(id: string, part: Partial<Omit<Team, "id">>): boolean {
  const all = getTeams();
  return all.some((t) => t.id === id) && keep(all.map((t) => (t.id === id ? { ...t, ...part } : t)));
}

export const removeTeam = (id: string) => keep(getTeams().filter((t) => t.id !== id));
