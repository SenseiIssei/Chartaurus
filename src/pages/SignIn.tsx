import { useState, type FormEvent } from "react";
import { LockKeyhole } from "lucide-react";
import { Card, Field, Notice } from "../components/ui";
import { inputCls } from "../design/primitives/controls";
import { readable, signIn, type SignIn as Said } from "../login";

/** In front of everything when the server asks for its access key. */
export function SignIn() {
  const [key, setKey] = useState("");
  const [said, setSaid] = useState<Said | "busy" | "">("");

  async function go(e: FormEvent) {
    e.preventDefault();
    setSaid("busy");
    const s = await signIn(key);
    if (s === "ok") window.location.reload();
    else setSaid(s);
  }

  return (
    <main className="min-h-dvh bg-canvas">
      <div className="mx-auto flex min-h-dvh w-full max-w-[420px] flex-col justify-center gap-4 p-4">
        <h1 className="text-center text-2xl font-semibold text-ink">Chartaurus</h1>
        <Card title="Sign in" icon={LockKeyhole}>
          <form onSubmit={(e) => void go(e)} className="grid gap-4">
            <p className="text-[15px] leading-relaxed text-muted">This server asks for its access key. It stands in the settings of the server as PYTHIA_ACCESS_KEY.</p>
            {/* So that a password manager can tell it apart from others. */}
            <input type="text" name="username" autoComplete="username" value="Chartaurus" readOnly hidden />
            <Field label="Access key">
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                autoFocus
                required
                value={key}
                onChange={(e) => setKey(e.target.value)}
                className={inputCls}
              />
            </Field>
            {readable() && (
              <Notice tone="warning">This connection is not encrypted. Others in the same network could read the key. Use https or a private network like a VPN.</Notice>
            )}
            <p role="alert" className="text-[13px] text-down empty:hidden">
              {said === "wrong" && "The access key is wrong."}
              {said === "wait" && "Too many wrong keys. Wait a moment."}
              {said === "silent" && "Your server does not answer."}
            </p>
            <button
              type="submit"
              disabled={said === "busy" || !key.trim()}
              className="min-h-[46px] rounded-control bg-accent px-4 text-[15px] font-semibold text-on-accent transition-opacity disabled:opacity-50"
            >
              {said === "busy" ? "One moment" : "Sign in"}
            </button>
          </form>
        </Card>
      </div>
    </main>
  );
}
