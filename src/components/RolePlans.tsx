// The four roles at fixed times: the plans there are, and one more out of the
// question set above. What asks them is planWatch.ts.

import { useState } from "react";
import { CalendarClock, Trash2 } from "lucide-react";
import { Button, Field, Toggle, inputCls } from "../design";
import { SwitchRow } from "../pagekit";
import { fmtClock, fmtDateTime, fmtDay } from "../lib/intl";
import { HOURS, MAX_FAILS, MAX_PLANS, OFTEN, aMonth, addPlan, nextTime, removePlan, setTell, switchPlan, usePlanAtWork, usePlans, samePlan, type Often, type Plan, type When } from "../plans";
import { hasHours, type RoleDays, type RolesPrice } from "../roles";
import { useTeams, type Team } from "../teams";
import { marketKey, marketLabel, parseMarketKey, type MarketRef } from "../trading/feeds";
import type { LlmProviderInfo } from "../types";
import { cents } from "./rolesText";

// i18n: words
const WHEN: Record<Often, string> = { hour: "Several times a day", day: "Every day", work: "Monday to Friday", week: "Once a week" };
// i18n: words
const SPAN: Record<RoleDays, string> = { "1": "1 day", "7": "7 days", "30": "30 days" };
const WEEK = [1, 2, 3, 4, 5, 6, 0];

const dayName = (d: number) => fmtDay(Date.UTC(2024, 0, 7 + d), "en-GB", { weekday: "long", timeZone: "UTC" });
const clock = (min: number) => fmtClock(new Date(2024, 0, 1, Math.floor(min / 60), min % 60), "en-GB", { hour: "2-digit", minute: "2-digit" });
const moment = (t: number) => fmtDateTime(t, "en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const everyHours = (h: number) => (h === 1 ? "Every hour" : `Every ${h} hours`);

export function planTimes(p: When): string {
  if (p.often === "hour") return everyHours(p.hours);
  return [WHEN[p.often], ...(p.often === "week" ? [dayName(p.weekday)] : []), clock(p.at)].join(", ");
}

export interface PlanQuestion {
  market: MarketRef;
  days: RoleDays;
  provider: LlmProviderInfo;
  model: string;
  script: number;
  price: RolesPrice | null;
  /** Then the plan is for the team, as it is when the time comes. */
  team?: Team;
  /** Its provider has no key here. */
  keyless?: boolean;
}

export function RolePlans({ question: q, providers, shown, onShow }: { question: PlanQuestion; providers: LlmProviderInfo[]; shown?: string; onShow: (ids: number[]) => void }) {
  const { plans, tell } = usePlans();
  const [often, setOften] = useState<Often>("day");
  const [hours, setHours] = useState(4);
  const [weekday, setWeekday] = useState(1);
  const [time, setTime] = useState("08:00");
  const [problem, setProblem] = useState("");
  const [h, m] = time.split(":").map(Number);
  const at = Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
  const full = plans.length >= MAX_PLANS;
  const hourly = often === "hour";
  const markets = q.team?.markets.flatMap((m) => parseMarketKey(m) ?? []) ?? [q.market];
  const times = aMonth({ often, hours }) * markets.length;
  const daily = hourly ? markets.find((m) => !hasHours(m)) : undefined;
  const next = { team: q.team?.id ?? "", market: marketKey(q.market), days: q.days, provider: q.provider.id, model: q.model.trim(), script: q.script, often, hours, weekday, at: at ?? 0 };
  // A second click must not pay twice.
  const there = plans.some((p) => samePlan(p, next));
  const add = () => {
    const ok = addPlan(next);
    setProblem(ok ? "" : "This device has no room for it or does not allow it.");
  };
  return (
    <>
      <p className="text-[13px] leading-relaxed text-muted">
        {q.team ? (
          <>Chartaurus asks this team by itself, as it is set up when the time comes, but without your note. The answers are kept with the others. It never sends an order.</>
        ) : (
          <>Chartaurus asks the question set above by itself, with your limits and wishes but without your note. The answer is kept with the others. It never sends an order.</>
        )}
      </p>
      {plans.length > 0 && (
        <ul className="mt-3 divide-y divide-line border-y border-line">
          {plans.map((p) => (
            <Line key={p.id} p={p} providers={providers} shown={shown} onShow={onShow} />
          ))}
        </ul>
      )}
      {plans.length > 0 && <SwitchRow label="Tell me when an answer is there" on={tell} onChange={setTell} />}
      {full ? (
        <p className="mt-3 text-[13px] text-muted">{`At most ${MAX_PLANS} plans. Delete one you no longer need.`}</p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="How often">
              <select className={inputCls} value={often} onChange={(e) => setOften(e.target.value as Often)}>
                {OFTEN.map((o) => (
                  <option key={o} value={o}>
                    {WHEN[o]}
                  </option>
                ))}
              </select>
            </Field>
            <div className={hourly ? "" : "grid grid-cols-2 gap-4"}>
              {hourly ? (
                <Field label="Time between two questions">
                  <select className={inputCls} value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                    {HOURS.map((h) => (
                      <option key={h} value={h}>
                        {everyHours(h)}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : (
                <Field label="Time">
                  <input type="time" className={`${inputCls} tabular`} value={time} onChange={(e) => setTime(e.target.value)} />
                </Field>
              )}
              {often === "week" && (
                <Field label="Day">
                  <select className={inputCls} value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                    {WEEK.map((d) => (
                      <option key={d} value={d}>
                        {dayName(d)}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
          </div>
          {hourly && (
            <p className="mt-3 text-[13px] leading-relaxed text-ink">
              <span>{`Up to ${(24 / hours) * markets.length} questions a day.`}</span>{" "}
              <span>{hours < 4 ? "Each one also gets the newest candles of 1 hour." : "Each one also gets the newest candles of 4 hours."}</span> <span>Nothing is asked while a market is closed.</span>
            </p>
          )}
          <p className="mt-3 text-[13px] leading-relaxed text-faint">
            {q.provider.local ? (
              <>The model runs on this computer and costs nothing.</>
            ) : q.provider.url ? (
              <>Four calls to your own server.</>
            ) : q.price ? (
              <>
                On your own key, usually about {cents(q.price.usual * times)} a month, at most {cents(q.price.most * times)}. Your spending limits for AI count here too.
              </>
            ) : (
              <>
                <span>Four calls on your own key. Chartaurus does not know the price of this model and does not count it.</span> <span>Set a limit at the provider.</span>
              </>
            )}{" "}
            {hourly ? (
              <span>Chartaurus has to be running, in the tray is enough, and the computer awake. It makes up for a time it missed by less than half an hour.</span>
            ) : (
              <span>Chartaurus has to be running, in the tray is enough, and the computer awake. It makes up for a time it missed by less than 6 hours.</span>
            )}
          </p>
          {daily && (
            <p className="mt-3 text-[13px] text-warn">
              {marketLabel(daily)}: <span>This market has no candles shorter than a day.</span>
            </p>
          )}
          <div className="mt-3">
            <Button icon={CalendarClock} disabled={(!hourly && at == null) || !!daily || there || q.keyless} onClick={add}>
              Plan this question
            </Button>
          </div>
          {problem && (
            <p role="alert" className="mt-2 text-[13px] text-down">
              {problem}
            </p>
          )}
        </>
      )}
    </>
  );
}

function Line({ p, providers, shown, onShow }: { p: Plan; providers: LlmProviderInfo[]; shown?: string; onShow: (ids: number[]) => void }) {
  const work = usePlanAtWork();
  const team = useTeams().find((t) => t.id === p.team);
  const now = team ?? { ...p, markets: [p.market] };
  const provider = providers.find((x) => x.id === now.provider)?.label ?? now.provider;
  const markets = now.markets.map((m) => marketLabel(parseMarketKey(m)!)).join(", ");
  const name = team ? team.name || "Team" : markets;
  const entries = p.last?.entries ?? [];
  return (
    <li className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0 text-[13px] leading-relaxed text-muted">
        <p className="break-words text-[14px] font-medium text-ink">
          {name}, {SPAN[now.days]}
        </p>
        {team && <p className="break-words">{markets}</p>}
        <p>{planTimes(p)}</p>
        <p className="break-words">{now.model ? `${provider}, ${now.model}` : provider}</p>
        {work?.id === p.id ? (
          <p className="mt-1 flex items-center gap-2 text-ink" role="status">
            <span>Working</span>
            <Button variant="ghost" size="sm" onClick={work.stop}>
              Stop
            </Button>
          </p>
        ) : (
          <>
            {p.last && <p className="break-words">{lastText(p)}</p>}
            {p.on ? <p>{`Next: ${moment(p.wait?.until ?? nextTime(p, Date.now()))}`}</p> : p.fails >= MAX_FAILS && <p className="text-warn">Switched itself off after three failures in a row.</p>}
            {entries.length > 0 && entries.join() !== shown && (
              <Button variant="ghost" size="sm" onClick={() => onShow(entries)}>
                Show
              </Button>
            )}
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Toggle on={p.on} label={`${name}: ${planTimes(p)}`} onChange={(on) => switchPlan(p.id, on)} />
        <button
          type="button"
          disabled={work?.id === p.id}
          onClick={() => removePlan(p.id)}
          aria-label="Delete"
          title="Delete"
          className="inline-flex h-9 w-9 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-ink disabled:opacity-40"
        >
          <Trash2 size={16} aria-hidden />
        </button>
      </div>
    </li>
  );
}

export function lastText({ last }: Pick<Plan, "last">): string {
  if (!last) return "";
  return `${last.entries.length ? "Last answer" : "No answer"}: ${moment(last.at)}${last.error ? `. ${last.error}` : ""}`;
}
