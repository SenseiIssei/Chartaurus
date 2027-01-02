import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { version } from "../package.json";
import { HERE, askGitHub, cleanUpdates, getUpdates, isNewer, newerThanHere, offered, releasePage, setUpdates, waitFor, watchUpdates } from "./updates";

const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64)";
const file = (name: string, state = "uploaded") => ({ name, state });
const answer = (v: string, ...assets: unknown[]) => ({ tag_name: `v${v}`, assets });
const DAY = 24 * 3_600_000;

describe("new versions", () => {
  it("compares by number, not by letter", () => {
    expect(isNewer("0.13.0", "0.9.5")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.13.0", "0.13.0")).toBe(false);
    expect(isNewer("0.12.9", "0.13.0")).toBe(false);
    for (const odd of ["", "1.0", "1.0.0-beta", "v1.0.0", "1.0.0/../x"]) expect(isNewer(odd, "0.1.0"), odd).toBe(false);
  });

  it("offers a version only once the file for this computer is there", () => {
    const all = answer("9.0.0", file("Chartaurus_9.0.0_x64-setup.exe"), file("Chartaurus_9.0.0_universal.dmg"), file("Chartaurus_9.0.0_amd64.deb"));
    for (const agent of [WIN, MAC, LINUX]) expect(offered(all, agent)).toBe("9.0.0");
    const early = answer("9.0.0", file("chartaurus-cli-v9.0.0-x86_64-pc-windows-msvc.zip"), file("Chartaurus_9.0.0_x64-setup.exe", "starter"));
    for (const agent of [WIN, MAC, LINUX]) expect(offered(early, agent)).toBe("");
    for (const odd of [null, [], "x", {}, { tag_name: "v9.0.0" }, { tag_name: 9, assets: [] }, answer("9.0.0", null), answer("9.0.0\n<b>", file("a-setup.exe"))]) expect(offered(odd, WIN)).toBe("");
  });

  it("asks a day after the last time, also when the clock was set back", () => {
    expect(waitFor(0, 5 * DAY)).toBe(0);
    expect(waitFor(5 * DAY, 5 * DAY + 1_000)).toBe(DAY - 1_000);
    expect(waitFor(5 * DAY, 6 * DAY)).toBe(0);
    expect(waitFor(5 * DAY, 4 * DAY)).toBe(0);
  });

  it("is on unless switched off, and survives spoiled storage", () => {
    expect(cleanUpdates(null)).toEqual({ on: true, asked: 0, newest: "", hidden: "" });
    expect(cleanUpdates({ on: false, asked: "x", newest: "javascript:1", hidden: "0.14.0" })).toEqual({ on: false, asked: 0, newest: "", hidden: "0.14.0" });
  });

  it("leads only to the project's own page", () => {
    expect(HERE).toBe(version);
    expect(releasePage("1.2.3")).toBe("https://github.com/SenseiIssei/Chartaurus/releases/tag/v1.2.3");
  });
});

describe("asking", () => {
  const get = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ now: 100 * DAY });
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("navigator", { userAgent: WIN });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
    vi.stubGlobal("fetch", get);
    get.mockReset().mockImplementation(async () => new Response(JSON.stringify(answer("99.0.0", file("Chartaurus_99.0.0_x64-setup.exe")))));
    setUpdates({ on: true, asked: 0, newest: "", hidden: "" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks once soon after the start and then once a day", async () => {
    const stop = watchUpdates();
    expect(get).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(21_000);
    expect(get).toHaveBeenCalledTimes(1);
    expect(newerThanHere(getUpdates())).toBe("99.0.0");
    await vi.advanceTimersByTimeAsync(DAY - 60_000);
    expect(get).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(get).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(3 * DAY);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("never asks by itself while it is off, and starts again when switched on", async () => {
    setUpdates({ on: false });
    const stop = watchUpdates();
    await vi.advanceTimersByTimeAsync(3 * DAY);
    expect(get).not.toHaveBeenCalled();
    setUpdates({ on: true });
    await vi.advanceTimersByTimeAsync(21_000);
    expect(get).toHaveBeenCalledTimes(1);
    setUpdates({ on: false });
    await vi.advanceTimersByTimeAsync(3 * DAY);
    expect(get).toHaveBeenCalledTimes(1);
    stop();
  });

  it("sends nothing about the person and keeps what it knew when GitHub does not answer", async () => {
    expect(await askGitHub()).toBe(true);
    const [url, how] = get.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/SenseiIssei/Chartaurus/releases/latest");
    expect(how).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    get.mockRejectedValueOnce(new Error("offline"));
    expect(await askGitHub()).toBe(false);
    get.mockResolvedValueOnce(new Response("", { status: 403 }));
    expect(await askGitHub()).toBe(false);
    expect(getUpdates().newest).toBe("99.0.0");
  });
});
