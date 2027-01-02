// One market after the other, for a team or a single question: on the page
// (RolesDesk.tsx) and at fixed times (planWatch.ts).

import { NothingNew, rolesPrepare, rolesSend, type RoleStep, type RolesEntry, type RolesQuestion } from "./roles";
import { errorText } from "./ticket";
import { marketLabel, type MarketRef } from "./trading/feeds";

export interface Asked {
  entries: RolesEntry[];
  /** The first thing that went wrong, with the market when there are several. */
  error: string;
  /** False: no model was asked, so nothing was paid for. */
  sent: boolean;
  /** No market had anything new: no answer, and nothing wrong either. */
  quiet: boolean;
}

export interface Watching {
  signal: AbortSignal;
  onMarket?: (m: MarketRef, i: number) => void;
  onStep?: (s: RoleStep) => void;
  /** Right before the first call. What it throws ends the round. */
  paying?: () => void;
}

/**
 * A market whose prices cannot be read is left out. What fails at the provider,
 * or at the limit for spending, would fail again at the next one, so that ends it.
 */
export async function rolesRound(provider: string, model: string, markets: MarketRef[], question: Omit<RolesQuestion, "market">, w: Watching): Promise<Asked> {
  const r: Asked = { entries: [], error: "", sent: false, quiet: false };
  let still = 0;
  const failed = (m: MarketRef, e: unknown) => {
    if (!w.signal.aborted) r.error ||= markets.length > 1 ? `${marketLabel(m)}: ${errorText(e)}` : errorText(e);
  };
  for (const [i, market] of markets.entries()) {
    if (w.signal.aborted) break;
    w.onMarket?.(market, i);
    let ask;
    try {
      ask = await rolesPrepare({ ...question, market }, w.signal);
    } catch (e) {
      if (e instanceof NothingNew) still++;
      else failed(market, e);
      continue;
    }
    if (w.signal.aborted) break;
    try {
      if (!r.sent) {
        r.sent = true;
        w.paying?.();
      }
      r.entries.push(await rolesSend(provider, model, ask, w.onStep ?? (() => undefined)));
    } catch (e) {
      failed(market, e);
      break;
    }
  }
  r.quiet = still > 0 && still === markets.length;
  return r;
}
