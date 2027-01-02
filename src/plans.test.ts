import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Plan } from "./plans";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Local time, as the plans mean it. 4 January 2027 is a Monday. */
const at = (d: number, h: number, m = 0) => new Date(2027, 0, d, h, m).getTime();

const roles = vi.hoisted(() => ({ rolesBusy: vi.fn(() => false), rolesPrepare: vi.fn(), rolesSend: vi.fn(), rolesStop: vi.fn(async () => null) }));
const told = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn(async () => null));
vi.mock("./roles", async (real) => ({ ...(await real<object>()), ...roles, loadSetup: () => ({}) }));
vi.mock("./tellDevice", () => ({ tellDevice: told }));
vi.mock("./script/store", () => ({ loadScripts: () => [{ id: 7, name: "mine" }] }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));

const box = new Map<string, string>();
let full = false;
const make = (p: Partial<Plan> = {}) => ({ team: "", market: "binance:BTCUSDT", days: "7" as const, provider: "ollama", model: "m", script: 0, often: "day" as const, hours: 4, weekday: 1, at: 480, ...p });

async function fresh() {
  vi.resetModules();
  return { p: await import("./plans"), w: await import("./planWatch") };
}

beforeEach(() => {
  box.clear();
  full = false;
  vi.useFakeTimers({ now: at(4, 7) });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a), clearTimeout: (t: number) => clearTimeout(t) }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => box.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error("full");
      box.set(k, v);
    },
  });
  Object.values(roles).forEach((f) => f.mockReset());
  roles.rolesBusy.mockReturnValue(false);
  roles.rolesPrepare.mockImplementation(async () => ({ bars: [] }));
  roles.rolesSend.mockImplementation(async () => ({ id: 42, name: "BTC/USDT", p: 0.58, days: 7 }));
  told.mockReset();
  invoke.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("when a plan is due", () => {
  it("knows every day, working days and one day of the week", async () => {
    const { p } = await fresh();
    expect(p.nextTime(make(), at(4, 7))).toBe(at(4, 8));
    expect(p.nextTime(make(), at(4, 8))).toBe(at(5, 8));
    expect(p.nextTime(make({ often: "work" }), at(8, 9))).toBe(at(11, 8));
    expect(p.nextTime(make({ often: "week", weekday: 0 }), at(4, 9))).toBe(at(10, 8));
    expect(p.nextTime(make({ often: "week", weekday: 1 }), at(4, 8))).toBe(at(11, 8));
  });

  it("is due once for each time, and not for times before it was made", async () => {
    const { p } = await fresh();
    const plan = { ...make(), id: "a", on: true, since: at(4, 7), ran: 0, fails: 0 } as Plan;
    expect(p.dueTime(plan, at(4, 7, 59))).toBeNull();
    expect(p.dueTime(plan, at(4, 8))).toBe(at(4, 8));
    expect(p.dueTime({ ...plan, ran: at(4, 8) }, at(4, 23))).toBeNull();
    expect(p.dueTime({ ...plan, since: at(4, 9) }, at(4, 10))).toBeNull();
    // After three days away it is one question, not three.
    expect(p.dueTime(plan, at(7, 9))).toBe(at(7, 8));
    expect(p.wakeTime({ ...plan, on: false }, at(4, 9))).toBe(Infinity);
  });

  it("knows every few hours, when the candles end", async () => {
    const { p } = await fresh();
    const utc = (h: number, m = 0) => Date.UTC(2027, 0, 4, h, m);
    const four = { ...make({ often: "hour" }), id: "a", on: true, since: utc(3), ran: 0, fails: 0 } as Plan;
    expect([p.nextTime(four, utc(3)), p.nextTime(four, utc(4)), p.nextTime({ ...four, hours: 1 }, utc(4, 30)), p.nextTime({ ...four, hours: 12 }, utc(13))]).toEqual([utc(4), utc(8), utc(5), utc(24)]);
    expect([p.dueTime(four, utc(3, 59)), p.dueTime(four, utc(4)), p.dueTime({ ...four, ran: utc(4) }, utc(7))]).toEqual([null, utc(4), null]);
    expect(p.dueTime(four, utc(17))).toBe(utc(16));
    expect([1, 2, 4, 8, 12].map((hours) => Math.round(p.aMonth({ often: "hour", hours })))).toEqual([730, 365, 182, 91, 61]);
    expect([p.addPlan(make({ often: "hour" })), p.addPlan(make({ often: "hour", at: 9 })), p.addPlan(make({ often: "hour", hours: 1 }))]).toEqual([true, false, true]);
    expect(p.cleanPlans(JSON.parse(JSON.stringify(p.getPlans()))).plans.map((x) => [x.often, x.hours])).toEqual([["hour", 4], ["hour", 1]]);
  });

  it("leaves out what it cannot read, and never more than five", async () => {
    const { p } = await fresh();
    const ok = { ...make(), id: "a", on: true, since: 1 };
    expect(p.cleanPlans(null)).toEqual({ plans: [], tell: true });
    expect(p.cleanPlans({ plans: [null, { ...ok, market: "x" }, { ...ok, often: "minute" }, { ...ok, often: "hour", hours: 3 }, { ...ok, often: "hour", hours: undefined }, { ...ok, days: "2" }, { ...ok, at: "8" }, { ...ok, since: null }] }).plans).toEqual([]);
    expect(p.cleanPlans({ plans: Array(9).fill(ok), tell: false })).toMatchObject({ tell: false, plans: { length: 5 } });
    expect(p.cleanPlans({ plans: [{ ...ok, at: 9999, weekday: 12, fails: -4 }] }).plans[0]).toMatchObject({ at: 1439, weekday: 6, fails: 0 });
    // As 0.14.0 kept them.
    expect(p.cleanPlans({ plans: [{ ...ok, team: undefined, last: { at: 1, entry: 9 } }] }).plans[0]).toMatchObject({ team: "", last: { at: 1, entries: [9] } });
  });
});

it("takes the same plan only once, and five in all", async () => {
  const { p } = await fresh();
  expect([p.addPlan(make()), p.addPlan(make({ weekday: 3 })), p.addPlan(make({ at: 481 })), p.addPlan(make({ often: "week" })), p.addPlan(make({ often: "week", weekday: 3 }))]).toEqual([true, false, true, true, true]);
  expect([p.addPlan(make({ days: "1" })), p.addPlan(make({ days: "30" }))]).toEqual([true, false]);
  expect(new Set(p.getPlans().plans.map((x) => x.id)).size).toBe(5);
});

it("knows a team by its name only, whatever it asks now", async () => {
  const { p } = await fresh();
  expect([p.addPlan(make({ team: "t" })), p.addPlan(make({ team: "t", market: "binance:ETHUSDT", days: "1" })), p.addPlan(make({ team: "u" })), p.addPlan(make())]).toEqual([true, false, true, true]);
  p.removePlansOf("t");
  expect(p.getPlans().plans.map((x) => x.team)).toEqual(["u", ""]);
});

describe("asking by itself", () => {
  const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it("asks at its time, once, keeps the answer and tells it", async () => {
    const { p, w } = await fresh();
    p.addPlan(make({ script: 7 }));
    const stop = w.watchPlans();
    await run(59 * 60_000);
    expect(roles.rolesPrepare).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenLastCalledWith("page_wake", { at: at(4, 8) });
    await run(60_000);
    expect(roles.rolesSend).toHaveBeenCalledTimes(1);
    expect(roles.rolesPrepare.mock.calls[0][0]).toMatchObject({ days: "7", notes: "", script: { id: 7 } });
    expect(p.getPlans().plans[0]).toMatchObject({ on: true, fails: 0, ran: at(4, 8), last: { entries: [42] } });
    expect(told).toHaveBeenCalledWith("BTC/USDT", expect.stringMatching(/58%.*in 7 days.*Nothing was ordered/), "roles:42");
    expect(invoke).toHaveBeenLastCalledWith("page_wake", { at: at(5, 8) });
    await run(23 * HOUR);
    expect(roles.rolesSend).toHaveBeenCalledTimes(1);
    await run(HOUR);
    expect(roles.rolesSend).toHaveBeenCalledTimes(2);
    stop();
    await run(3 * DAY);
    expect(roles.rolesSend).toHaveBeenCalledTimes(2);
  });

  it("writes the time down before it pays, and asks nothing when it cannot", async () => {
    const { p, w } = await fresh();
    p.addPlan(make());
    vi.setSystemTime(at(4, 8));
    roles.rolesSend.mockImplementation(async () => {
      expect(JSON.parse(box.get("pythia.roles.plans")!).plans[0].ran).toBe(at(4, 8));
      return { id: 1, name: "x", p: 0.5, days: 7 };
    });
    await w.runPlan(w.pickPlan(Date.now())!);
    expect(roles.rolesSend).toHaveBeenCalledTimes(1);
    vi.setSystemTime(at(5, 8));
    full = true;
    await w.runPlan(w.pickPlan(Date.now())!);
    expect(roles.rolesSend).toHaveBeenCalledTimes(1);
  });

  it("tries the prices three times and the paid question only once", async () => {
    const { p, w } = await fresh();
    p.addPlan(make());
    roles.rolesPrepare.mockRejectedValue(new Error("offline"));
    const stop = w.watchPlans();
    await run(HOUR);
    expect(roles.rolesPrepare).toHaveBeenCalledTimes(1);
    expect(p.getPlans().plans[0]).toMatchObject({ ran: 0, wait: { tries: 1 } });
    await run(2 * HOUR);
    expect(roles.rolesPrepare).toHaveBeenCalledTimes(3);
    expect(p.getPlans().plans[0]).toMatchObject({ on: true, fails: 1, last: { error: "offline" } });
    roles.rolesPrepare.mockImplementation(async () => ({}));
    roles.rolesSend.mockRejectedValue(new Error("over the limit"));
    await run(5 * DAY);
    // The second and the third failure, then it is off.
    expect(roles.rolesSend).toHaveBeenCalledTimes(2);
    expect(p.getPlans().plans[0]).toMatchObject({ on: false, fails: 3, last: { error: "over the limit" } });
    expect(invoke).toHaveBeenLastCalledWith("page_wake", { at: 0 });
    expect(told).not.toHaveBeenCalled();
    stop();
  });

  it("asks each market of a team, with what the team is by then", async () => {
    const { p, w } = await fresh();
    const t = await import("./teams");
    const id = t.addTeam({ name: "Coins", markets: ["binance:BTCUSDT"], days: "1", provider: "custom", model: "big", script: 0, setup: { points: 3, maxTokens: 6000, minutes: 0, pro: "volume", con: "", risk: "", sum: "" } });
    p.addPlan(make({ team: id }));
    t.changeTeam(id, { markets: ["binance:BTCUSDT", "binance:XUSDT", "binance:ETHUSDT"] });
    roles.rolesPrepare.mockImplementation(async (q: { market: { symbol: string } }) => {
      if (q.market.symbol === "XUSDT") throw new Error("no such market");
      return {};
    });
    let n = 0;
    roles.rolesSend.mockImplementation(async () => ({ id: ++n, name: `M${n}`, p: 0.5 + n / 10, days: 1 }));
    vi.setSystemTime(at(4, 8));
    await w.runPlan(w.pickPlan(Date.now())!);
    expect(roles.rolesSend.mock.calls.map((c) => c.slice(0, 2))).toEqual([["custom", "big"], ["custom", "big"]]);
    expect(roles.rolesPrepare.mock.calls[0][0]).toMatchObject({ days: "1", notes: "", setup: { points: 3, pro: "volume" }, team: { id, name: "Coins" } });
    expect(p.getPlans().plans[0]).toMatchObject({ fails: 0, ran: at(4, 8), last: { entries: [1, 2], error: "X/USDT: no such market" } });
    expect(told).toHaveBeenCalledWith("Coins", expect.stringMatching(/M1 60%, M2 70%.*Nothing was ordered/), "roles:1");

    // What fails at the provider would fail at the next market too.
    vi.setSystemTime(at(5, 8));
    roles.rolesSend.mockReset();
    roles.rolesSend.mockRejectedValue(new Error("over the limit"));
    await w.runPlan(w.pickPlan(Date.now())!);
    expect(roles.rolesSend).toHaveBeenCalledTimes(1);
    expect(p.getPlans().plans[0]).toMatchObject({ fails: 1, last: { entries: [], error: "BTC/USDT: over the limit" } });

    vi.setSystemTime(at(6, 8));
    t.removeTeam(id);
    await w.runPlan(w.pickPlan(Date.now())!);
    expect(roles.rolesSend).toHaveBeenCalledTimes(1);
    expect(p.getPlans().plans[0]).toMatchObject({ fails: 2, last: { error: "The team of this plan is gone." } });
  });

  it("asks every few hours with short candles, and not while a market is closed", async () => {
    vi.setSystemTime(Date.UTC(2027, 0, 4, 3));
    const utc = (h: number) => Date.UTC(2027, 0, 4, h);
    const { p, w } = await fresh();
    const { NothingNew } = await import("./roles");
    p.addPlan(make({ often: "hour" }));
    const stop = w.watchPlans();
    await run(HOUR);
    expect(roles.rolesPrepare.mock.calls[0][0]).toMatchObject({ every: { hours: 4, time: utc(4) } });
    roles.rolesPrepare.mockRejectedValue(new NothingNew());
    await run(4 * HOUR);
    expect([roles.rolesPrepare.mock.calls.length, roles.rolesSend.mock.calls.length]).toEqual([2, 1]);
    // Neither an answer nor a failure: the last answer stays.
    expect(p.getPlans().plans[0]).toMatchObject({ ran: utc(8), fails: 0, wait: undefined, last: { entries: [42] } });
    stop();
  });

  it("goes on every few hours after what cost nothing, and ends itself after what did", async () => {
    vi.setSystemTime(Date.UTC(2027, 0, 4, 3));
    const { p, w } = await fresh();
    p.addPlan(make({ often: "hour", hours: 1 }));
    const stop = w.watchPlans();
    roles.rolesPrepare.mockRejectedValue(new Error("offline"));
    await run(5 * HOUR + HOUR / 2);
    expect(p.getPlans().plans[0]).toMatchObject({ on: true, fails: 0, last: { error: "offline" } });
    roles.rolesPrepare.mockImplementation(async () => ({}));
    roles.rolesSend.mockRejectedValue("AI budget: the daily cap of $12.00 would be crossed (spent $12.0000, this call up to $0.9000); not called");
    await run(5 * HOUR);
    expect([roles.rolesSend.mock.calls.length, p.getPlans().plans[0].on, p.getPlans().plans[0].fails]).toEqual([5, true, 0]);
    roles.rolesSend.mockRejectedValue(new Error("a role answered without a single point"));
    await run(9 * HOUR);
    expect([roles.rolesSend.mock.calls.length, p.getPlans().plans[0].on]).toEqual([8, false]);
    stop();
  });

  it("leaves out a time of an hourly plan that is long gone, and keeps the last answer", async () => {
    vi.setSystemTime(Date.UTC(2027, 0, 4, 3));
    const { p, w } = await fresh();
    p.addPlan(make({ often: "hour" }));
    p.changePlan(p.getPlans().plans[0].id, { last: { at: 1, entries: [9] } });
    vi.setSystemTime(Date.UTC(2027, 0, 4, 4, 29));
    expect(w.pickPlan(Date.now())).not.toBeNull();
    vi.setSystemTime(Date.UTC(2027, 0, 4, 4, 31));
    expect(w.pickPlan(Date.now())).toBeNull();
    expect(p.getPlans().plans[0]).toMatchObject({ ran: Date.UTC(2027, 0, 4, 4), last: { entries: [9] } });
  });

  it("makes up for a short absence and only notes a long one", async () => {
    const { p, w } = await fresh();
    p.addPlan(make());
    vi.setSystemTime(at(4, 15));
    expect(w.pickPlan(Date.now())).toBeNull();
    expect(p.getPlans().plans[0]).toMatchObject({ ran: at(4, 8), last: { at: at(4, 8) }, fails: 0 });
    vi.setSystemTime(at(5, 13));
    expect(w.pickPlan(Date.now())?.time).toBe(at(5, 8));
  });

  it("waits while the person asks, stops when told, and is not harsh about that", async () => {
    const { p, w } = await fresh();
    p.addPlan(make());
    vi.setSystemTime(at(4, 8));
    roles.rolesBusy.mockReturnValue(true);
    await w.runPlan(w.pickPlan(Date.now())!);
    expect(roles.rolesPrepare).not.toHaveBeenCalled();
    expect(w.pickPlan(Date.now())).toBeNull();
    roles.rolesBusy.mockReturnValue(false);
    vi.setSystemTime(at(4, 8, 1));
    roles.rolesSend.mockImplementation(async () => {
      p.planAtWork()!.stop();
      throw "stopped";
    });
    await w.runPlan(w.pickPlan(Date.now())!);
    expect(roles.rolesStop).toHaveBeenCalled();
    expect(p.planAtWork()).toBeNull();
    expect(p.getPlans().plans[0]).toMatchObject({ on: true, fails: 0, ran: at(4, 8), last: { error: "You stopped it." } });
  });

  it("stays away when it was deleted or switched off while it worked", async () => {
    const { p, w } = await fresh();
    p.addPlan(make());
    vi.setSystemTime(at(4, 8));
    const id = p.getPlans().plans[0].id;
    roles.rolesSend.mockImplementation(async () => {
      p.switchPlan(id, false);
      throw new Error("no");
    });
    await w.runPlan(w.pickPlan(Date.now())!);
    expect(p.getPlans().plans[0].on).toBe(false);
    p.removePlan(id);
    expect(p.changePlan(id, { on: true })).toBe(false);
    expect(p.getPlans().plans).toEqual([]);
  });
});
