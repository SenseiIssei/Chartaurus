import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { USUAL_SETUP } from "./roles";

const box = new Map<string, string>();
let full = false;
const team = { name: "Coins", markets: ["binance:BTCUSDT"], days: "7" as const, provider: "ollama", model: "", script: 0, setup: USUAL_SETUP };

beforeEach(() => {
  box.clear();
  full = false;
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => box.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error("full");
      box.set(k, v);
    },
  });
});
afterEach(() => void vi.unstubAllGlobals());

const fresh = async () => {
  vi.resetModules();
  return import("./teams");
};

it("keeps teams, changes them and never has more than six", async () => {
  const t = await fresh();
  const ids = Array.from({ length: 7 }, () => t.addTeam(team, 5));
  expect(ids[6]).toBe("");
  expect(new Set(ids).size).toBe(7);
  expect(t.changeTeam(ids[0], { name: "Calm" })).toBe(true);
  expect(t.changeTeam("gone", { name: "x" })).toBe(false);
  t.removeTeam(ids[1]);
  const again = await fresh();
  expect(again.getTeams()).toHaveLength(5);
  expect(again.getTeams()[0]).toEqual({ ...team, id: ids[0], name: "Calm" });
  full = true;
  expect(again.changeTeam(ids[0], { name: "no" })).toBe(false);
  expect(again.getTeams()[0].name).toBe("Calm");
});

it("leaves out what it cannot read", async () => {
  const { cleanTeams } = await fresh();
  const ok = { ...team, id: "a" };
  expect(cleanTeams(null)).toEqual([]);
  expect(cleanTeams([null, { ...ok, id: 3 }, { ...ok, markets: ["x"] }, { ...ok, markets: "binance:BTCUSDT" }, { ...ok, days: "2" }, { ...ok, provider: null }])).toEqual([]);
  expect(cleanTeams([ok, ok])).toEqual([ok]);
  const many = ["A", "B", "C", "D", "E", "F"].map((x) => `binance:${x}USDT`);
  expect(cleanTeams([{ ...ok, name: "n".repeat(99), markets: [many[0], ...many], script: -1, setup: { points: 99 } }])[0]).toEqual({ ...ok, name: "n".repeat(40), markets: many.slice(0, 5), setup: { ...USUAL_SETUP, points: 8 } });
});
