// Asks the four roles when a plan's time has come (plans.ts), one plan after the
// other, whatever page is open. What comes back is kept and shown like any other
// answer: nothing here knows an order.
//
// The desktop app closes its page in the tray to save memory (rest.rs), so it is
// told when to open it again for the next plan.

import { inDays } from "./components/rolesText";
import { keepOpen } from "./keepOpen";
import { share } from "./pagekit/format";
import { LATE, MAX_FAILS, changePlan, dueTime, getPlans, onPlans, setPlanAtWork, wakeTime, type Plan } from "./plans";
import { loadSetup, rolesBusy, rolesPrepare, rolesSend, rolesStop, type RolesEntry } from "./roles";
import { loadScripts } from "./script/store";
import { tellDevice } from "./tellDevice";
import { errorText } from "./ticket";
import { parseMarketKey } from "./trading/feeds";

const MINUTE = 60_000;
/** A timer stands still while the computer sleeps, so none is longer than this. */
const NAP = 10 * MINUTE;
const AGAIN = 10 * MINUTE;
const TRIES = 3;

/** The plan to ask now. Times that are long gone are only written down. */
export function pickPlan(now: number): { plan: Plan; time: number } | null {
  for (const plan of getPlans().plans) {
    const time = plan.on ? dueTime(plan, now) : null;
    if (time == null) continue;
    if (now - time > LATE) changePlan(plan.id, { ran: time, wait: undefined, last: { at: time, error: "Chartaurus was closed or the computer asleep." } });
    else if ((plan.wait?.until ?? 0) <= now) return { plan, time };
  }
  return null;
}

export async function runPlan({ plan: p, time }: { plan: Plan; time: number }): Promise<void> {
  const tries = p.wait?.tries ?? 0;
  // The person is asking something right now.
  if (rolesBusy()) return void changePlan(p.id, { wait: { until: Date.now() + MINUTE, tries } });
  const done = keepOpen();
  const c = new AbortController();
  setPlanAtWork({
    id: p.id,
    stop: () => {
      c.abort();
      void rolesStop();
    },
  });
  try {
    const script = p.script ? loadScripts().find((s) => s.id === p.script) : undefined;
    if (p.script && !script) throw new Error("The script of this plan is gone.");
    let ask;
    try {
      ask = await rolesPrepare({ market: parseMarketKey(p.market)!, days: p.days, notes: "", setup: loadSetup(), script }, c.signal);
    } catch (e) {
      // Nothing is paid for yet. After a night's sleep the network needs a moment.
      if (!c.signal.aborted && tries + 1 < TRIES) return void changePlan(p.id, { wait: { until: Date.now() + AGAIN, tries: tries + 1 } });
      throw e;
    }
    if (!changePlan(p.id, { ran: time, wait: undefined })) throw new Error("This device has no room for it or does not allow it.");
    const e = await rolesSend(p.provider, p.model, ask, () => undefined);
    changePlan(p.id, { last: { at: Date.now(), entry: e.id }, fails: 0 });
    if (getPlans().tell) tellAnswer(e);
  } catch (e) {
    const stopped = c.signal.aborted;
    const fails = stopped ? p.fails : p.fails + 1;
    const now = getPlans().plans.find((x) => x.id === p.id);
    changePlan(p.id, { ran: time, wait: undefined, fails, on: !!now?.on && fails < MAX_FAILS, last: { at: Date.now(), error: stopped ? "You stopped it." : errorText(e) } });
  } finally {
    setPlanAtWork(null);
    done();
  }
}

function tellAnswer(e: RolesEntry): void {
  const chance = `${share(e.p)} that the price is higher ${inDays(e.days)}`;
  const nothing = "An opinion, no advice. Nothing was ordered.";
  tellDevice(e.name, [chance, nothing].join(". "), `roles:${e.id}`);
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
