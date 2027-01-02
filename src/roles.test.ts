import { describe, expect, it, vi } from "vitest";
import { NothingNew, USUAL_SETUP, orderFor, priceAt, rolesPrepare, settleDue, type RolesEntry, type RolesReport } from "./roles";
import type { Bar } from "./trading/bars";
import type { Market } from "./types";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;
const btc = { source: "binance", symbol: "BTCUSDT" } as const;
const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1 });
const report: RolesReport = { pro: ["a"], con: ["b"], risks: ["c"], summary: "s", changeMind: "", stop: 90.1234567, target: 120, facts: "f", inputTokens: 1, outputTokens: 1 };
const entry = (over: Partial<RolesEntry> = {}): RolesEntry => ({ id: 1, market: "binance:BTCUSDT", name: "BTC/USDT", provider: "x", model: "m", days: 7, at: NOW - HOUR, due: NOW, price: 100, p: 0.6, base: 0.5, counts: true, report, ...over });
const markets = [{ id: "crypto:BTC/USD", symbol: "BTC/USD", venue: "crypto" }] as Market[];

describe("the price when an answer's time is over", () => {
  it("is the last one before that moment, never a later one", async () => {
    const read = vi.fn(async () => [bar(NOW - 2 * HOUR, 1), bar(NOW - HOUR, 2), bar(NOW - HOUR / 2, 3), bar(NOW, 4)]);
    expect(await priceAt(btc, NOW, read)).toBe(2);
    expect(read).toHaveBeenCalledWith(btc, "1h", NOW, undefined, 100);
  });
  it("is unknown when the market has been silent for days", async () => {
    expect(await priceAt(btc, NOW, async () => [bar(NOW - 8 * DAY, 1)])).toBeNull();
    expect(await priceAt(btc, NOW, async () => [])).toBeNull();
  });
});

describe("asked every few hours", () => {
  const signal = new AbortController().signal;
  const q = (hours: number, source: "binance" | "alphavantage" = "binance") => ({ market: { source, symbol: "BTCUSDT" }, days: "1" as const, notes: "", setup: USUAL_SETUP, every: { hours, time: NOW } });
  const rows = (...ts: number[]) => ts.map((t) => [t, "1", "2", "1", "2", "3"]);
  const asked: string[] = [];
  const serve = (...ts: number[]) =>
    vi.stubGlobal("fetch", async (url: string) => {
      const tf = new URL(url).searchParams.get("interval")!;
      asked.push(tf);
      return { ok: true, status: 200, json: async () => (tf === "1d" ? rows(NOW - DAY) : rows(...ts)) };
    });

  it("gets candles of one hour or four as well", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    serve(NOW - HOUR, NOW);
    expect(await rolesPrepare(q(2), signal)).toMatchObject({ shortHours: 1, short: [[NOW - HOUR], [NOW]].map(([t]) => [t, 1, 2, 1, 2, 3]) });
    expect(await rolesPrepare(q(8), signal)).toMatchObject({ shortHours: 4 });
    expect(asked).toEqual(["1h", "1d", "4h", "1d"]);
    expect(await rolesPrepare({ ...q(1), every: undefined }, signal)).not.toHaveProperty("short");
    vi.unstubAllGlobals();
  });
  it("has nothing to ask when nothing was traded since, or where there are only days", async () => {
    serve(NOW - 3 * HOUR);
    await expect(rolesPrepare(q(2), signal)).rejects.toBeInstanceOf(NothingNew);
    await expect(rolesPrepare(q(2, "alphavantage"), signal)).rejects.toThrow("no candles shorter than a day");
    vi.unstubAllGlobals();
  });
});

it("scores what is over, once, and goes on when one market cannot be read", async () => {
  const entries = [entry(), entry({ id: 2, due: NOW + 1 }), entry({ id: 3, counts: false }), entry({ id: 4, end: 5 }), entry({ id: 5, market: "binance:ETHUSDT" })];
  const view = { entries, scores: [], enough: 30 };
  const settled: [number, number][] = [];
  const at = async (m: { symbol: string }) => {
    if (m.symbol === "BTCUSDT") throw new Error("too many requests");
    return 7;
  };
  const done = await settleDue(view, NOW, at, async (id, end) => {
    settled.push([id, end]);
    return { ...view, enough: 99 };
  });
  expect(settled).toEqual([[5, 7]]);
  expect(done.enough).toBe(99);
});

describe("the way to an order", () => {
  it("fills in practice money, stop and target, and leaves the amount to the person", () => {
    const o = orderFor(entry(), markets, NOW);
    expect(o).toEqual({ prefill: { marketId: "crypto:BTC/USD", side: "buy", kind: "market", route: "paper", draft: true, stopLoss: 90.1235, takeProfit: 120 } });
  });
  it.each([
    ["no higher price expected", { p: 0.5 }],
    ["no levels", { report: { ...report, stop: undefined } }],
    ["an old answer", { at: NOW - 2 * DAY }],
    ["a perp", { market: "hyperliquid:BTC" }],
    ["a pair in lira", { market: "binance:BTCTRY" }],
  ])("is closed for %s", (_, over) => {
    expect(orderFor(entry(over), markets, NOW)).toHaveProperty("why");
  });
});
