// Asks the four roles when a plan's time has come (plans.ts), one plan after the
// other, whatever page is open. What comes back is kept and shown like any other
// answer: nothing here knows an order.
//
// The desktop app closes its page in the tray to save memory (rest.rs), so it is
// told when to open it again for the next plan.

import { inDays } from "./components/rolesText";
import { keepOpen } from "./keepOpen";
import { share } from "./pagekit/format";
import { MAX_FAILS, changePlan, dueTime, getPlans, lateBy, onPlans, setPlanAtWork, wakeTime, type Plan } from "./plans";
import { loadSetup, rolesBusy, rolesStop, type RolesEntry } from "./roles";
import { rolesRound } from "./rolesRound";
import { loadScripts } from "./script/store";
import { getTeams } from "./teams";
import { tellDevice } from "./tellDevice";
import { errorText } from "./ticket";
import { parseMarketKey } from "./trading/feeds";

const MINUTE = 60_000;
/** A timer stands still while the computer sleeps, so none is longer than this. */
const NAP = 10 * MINUTE;
const AGAIN = 10 * MINUTE;
const TRIES = 3;
/** How the budget says no before a call (ai_budget.rs). */
const REFUSED = /AI budget: .*not called/;

/** The plan to ask now. Times that are long gone are only written down. */
export function pickPlan(now: number): { plan: Plan; time: number } | null {
  for (const plan of getPlans().plans) {
    const time = plan.on ? dueTime(plan, now) : null;
    if (time == null) continue;
    if (now - time > lateBy(plan))
      // The next one is near, so the last answer stays on the page.
      changePlan(plan.id, { ran: time, wait: undefined, ...(plan.often !== "hour" && { last: { at: time, entries: [], error: "Chartaurus was closed or the computer asleep." } }) });
    else if ((plan.wait?.until ?? 0) <= now) return { plan, time };
  }
  return null;
}

export async function runPlan({ plan: p, time }: { plan: Plan; time: number }): Promise<void> {
  const tries = p.wait?.tries ?? 0;
  // The person is asking something right now.
  if (rolesBusy()) return void changePlan(p.id, { wait: { until: Date.now() + MINUTE, tries } });
  const done = keepOpen();
  const hourly = p.often === "hour";
  let free = false;
  const c = new AbortController();
  setPlanAtWork({
    id: p.id,
    stop: () => {
      c.abort();
      void rolesStop();
    },
  });
  try {
    const team = getTeams().find((t) => t.id === p.team);
    if (p.team && !team) throw new Error("The team of this plan is gone.");
    const q = team ?? { ...p, name: "", markets: [p.market], setup: loadSetup() };
    const script = q.script ? loadScripts().find((s) => s.id === q.script) : undefined;
    if (q.script && !script) throw new Error("The script of this plan is gone.");
    const markets = q.markets.flatMap((m) => parseMarketKey(m) ?? []);
    const { entries, error, sent, quiet } = await rolesRound(
      q.provider,
      q.model,
      markets,
      { days: q.days, notes: "", setup: q.setup, script, team: team && { id: team.id, name: team.name }, ...(hourly && { every: { hours: p.hours, time } }) },
      {
        signal: c.signal,
        paying: () => {
          if (!changePlan(p.id, { ran: time, wait: undefined })) throw new Error("This device has no room for it or does not allow it.");
        },
      },
    );
    if (quiet) return void changePlan(p.id, { ran: time, wait: undefined });
    // Nothing is paid for yet. After a night's sleep the network needs a moment.
    if (!sent && !c.signal.aborted && tries + 1 < TRIES) return void changePlan(p.id, { wait: { until: Date.now() + AGAIN, tries: tries + 1 } });
    // A plan for every hour goes on after a night without a network, or when the
    // day's spending limit is used up: that costs nothing.
    free = hourly && (!sent || REFUSED.test(error));
    if (!entries.length) throw new Error(error);
    const why = c.signal.aborted ? "You stopped it." : error;
    changePlan(p.id, { last: { at: Date.now(), entries: entries.map((e) => e.id), ...(why && { error: why }) }, fails: 0 });
    if (getPlans().tell && !c.signal.aborted) tellAnswer(entries, q.name);
  } catch (e) {
    const stopped = c.signal.aborted;
    const fails = stopped || free ? p.fails : p.fails + 1;
    const now = getPlans().plans.find((x) => x.id === p.id);
    changePlan(p.id, { ran: time, wait: undefined, fails, on: !!now?.on && fails < MAX_FAILS, last: { at: Date.now(), entries: [], error: stopped ? "You stopped it." : errorText(e) } });
  } finally {
    setPlanAtWork(null);
    done();
  }
}

function tellAnswer(entries: RolesEntry[], team: string): void {
  const [e] = entries;
  const chance = `${share(e.p)} that the price is higher ${inDays(e.days)}`;
  const chances = `Chance of a higher price ${inDays(e.days)}: ${entries.map((x) => `${x.name} ${share(x.p)}`).join(", ")}`;
  const nothing = "An opinion, no advice. Nothing was ordered.";
  tellDevice(team || e.name, [team ? chances : chance, nothing].join(". "), `roles:${e.id}`);
}

/** Returns what ends it. */
export function watchPlans(): () => void {
  let timer = 0;
  let busy = false;
  let ended = false;
  let told = -1;
  const round = async () => {
    if (busy || ended) return;
    busy = true;
    try {
      for (let next = pickPlan(Date.now()); next && !ended; next = pickPlan(Date.now())) await runPlan(next);
    } finally {
      busy = false;
      rest();
    }
  };
  const rest = () => {
    window.clearTimeout(timer);
    if (ended || busy) return;
    const now = Date.now();
    const at = Math.min(...getPlans().plans.map((p) => wakeTime(p, now)));
    const wake = Number.isFinite(at) ? at : 0;
    if (wake !== told) {
      told = wake;
      void import("@tauri-apps/api/core").then(({ invoke }) => invoke("page_wake", { at: wake })).catch(() => undefined);
    }
    if (wake) timer = window.setTimeout(() => void round(), Math.min(NAP, Math.max(0, at - now)));
  };
  const off = onPlans(rest);
  // Back from sleep, or the person is back.
  const seen = () => void round();
  document.addEventListener("visibilitychange", seen);
  void round();
  return () => {
    ended = true;
    off();
    document.removeEventListener("visibilitychange", seen);
    window.clearTimeout(timer);
  };
}
