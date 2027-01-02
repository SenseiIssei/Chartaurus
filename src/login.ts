// Signing in to a server that serves these pages itself and asks for an access
// key (server/src/login.rs). Every other build never asks: there is no door.
import { OWN } from "./engine/serverEngine";

export interface Door {
  /** The server has an access key. */
  needed: boolean;
  ok: boolean;
}
const OPEN: Door = { needed: false, ok: true };

/** A server that does not answer counts as open: the app itself then says that nothing arrives. */
export async function door(own = OWN): Promise<Door> {
  if (!own) return OPEN;
  try {
    const r = await fetch("/api/login", { cache: "no-store" });
    return r.ok ? ((await r.json()) as Door) : OPEN;
  } catch {
    return OPEN;
  }
}

export type SignIn = "ok" | "wrong" | "wait" | "silent";

export async function signIn(key: string): Promise<SignIn> {
  try {
    const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    return r.ok ? "ok" : r.status === 401 ? "wrong" : r.status === 429 ? "wait" : "silent";
  } catch {
    return "silent";
  }
}

export async function signOut(): Promise<void> {
  await fetch("/api/login/end", { method: "POST" }).catch(() => undefined);
  window.location.reload();
}

/** After a refusal or a lost connection: back to the sign-in when it has run out or the key is another one. */
export async function askAgain(own = OWN, reload = () => window.location.reload()): Promise<void> {
  if (!(await door(own)).ok) reload();
}

/** Whether others in the same network could read what is sent. */
export const readable = (at: Pick<Location, "protocol" | "hostname"> = window.location): boolean =>
  at.protocol === "http:" && !/^(localhost|127(\.\d+){3}|\[::1\]|.*\.localhost)$/.test(at.hostname);

/** What somebody typed as an address that can be opened, or null. Without a word in front a name means https, a number or this computer http. */
export function address(typed: string): string | null {
  const t = typed.trim();
  if (!t) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `${/^(\d+(\.\d+){3}|localhost|\[.*\])(:\d+)?\/?$/i.test(t) ? "http" : "https"}://${t}`);
    // A name or password in an address would be sent along and end up in the history.
    return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin + u.pathname : null;
  } catch {
    return null;
  }
}
