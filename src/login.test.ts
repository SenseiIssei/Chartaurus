import { afterEach, expect, test, vi } from "vitest";
import { address, askAgain, door, readable, signIn } from "./login";

afterEach(() => vi.unstubAllGlobals());
const answers = (status: number, body: unknown = null) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body === null ? null : JSON.stringify(body), { status })));

test("other builds never ask", async () => {
  answers(200, { needed: true, ok: false });
  expect(await door(false)).toEqual({ needed: false, ok: true });
  expect(fetch).not.toHaveBeenCalled();
});

test("only a clear no leads back to the sign-in", async () => {
  const reload = vi.fn();
  answers(200, { needed: true, ok: true });
  await askAgain(true, reload);
  answers(502);
  await askAgain(true, reload);
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
  await askAgain(true, reload);
  expect(reload).not.toHaveBeenCalled();
  answers(200, { needed: true, ok: false });
  await askAgain(true, reload);
  expect(reload).toHaveBeenCalledOnce();
});

test("signing in says what went wrong", async () => {
  for (const [status, said] of [[204, "ok"], [401, "wrong"], [429, "wait"], [502, "silent"]] as const) {
    answers(status);
    expect(await signIn("k")).toBe(said);
  }
});

test("which connections others can read", () => {
  const at = (u: string) => readable(new URL(u));
  expect(["https://a.example", "http://localhost:8787", "http://127.0.0.1:8787", "http://[::1]:8787"].map(at)).toEqual([false, false, false, false]);
  expect(["http://192.168.1.5:8787", "http://a.example", "http://127.0.0.1.evil.example"].map(at)).toEqual([true, true, true]);
});

test("an address that can be opened", () => {
  expect(address(" trade.example.org ")).toBe("https://trade.example.org/");
  expect(address("http://192.168.1.5:8787")).toBe("http://192.168.1.5:8787/");
  expect(address("100.101.102.103:8787")).toBe("http://100.101.102.103:8787/");
  expect(address("localhost:8787")).toBe("http://localhost:8787/");
  for (const bad of ["", "file:///etc", "javascript://x", "https://me:secret@example.org", "two words"]) expect(address(bad)).toBeNull();
});
