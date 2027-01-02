import { useEffect, useState } from "react";
import { Server } from "lucide-react";
import { Button, Card, Field } from "./ui";
import { inputCls } from "../design/primitives/controls";
import { isTauri } from "../engine";
import { address, door, signOut } from "../login";

const KEY = "pythia.server.address";
const MANUAL = "https://github.com/SenseiIssei/Chartaurus/blob/main/docs/SERVER.md";

/** In the app: the way to a server of one's own. On that server: signing out. */
export function OwnServerCard() {
  return isTauri() ? <Way /> : <Out />;
}

function Way() {
  const [typed, setTyped] = useState(() => localStorage.getItem(KEY) ?? "");
  const to = address(typed);
  return (
    <Card title="Own server" icon={Server}>
      <p className="text-[15px] leading-relaxed text-muted">
        Chartaurus can also run on a computer that is always on. You then watch and steer it in the browser, on the phone too, and sign in with an access key.
      </p>
      <Field label="Address" className="mt-3">
        <input
          type="url"
          inputMode="url"
          spellCheck={false}
          placeholder="https://chartaurus.example.org"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            localStorage.setItem(KEY, e.target.value.trim());
          }}
          className={inputCls}
        />
      </Field>
      <div className="mt-3 flex flex-wrap items-center gap-4 text-[15px]">
        {to && (
          <a href={to} target="_blank" rel="noreferrer noopener" className="inline-flex min-h-[40px] items-center rounded-control bg-surface-2 px-4 font-semibold text-ink">
            Open in the browser
          </a>
        )}
        <a href={MANUAL} target="_blank" rel="noreferrer noopener" className="text-accent underline">
          How to set it up
        </a>
      </div>
    </Card>
  );
}

function Out() {
  const [asked, setAsked] = useState(false);
  useEffect(() => void door().then((d) => setAsked(d.needed)), []);
  if (!asked) return null;
  return (
    <Card title="Own server" icon={Server}>
      <p className="text-[15px] leading-relaxed text-muted">This browser stays signed in for 30 days. A new access key on the server signs every device out.</p>
      <Button className="mt-3" onClick={() => void signOut()}>
        Sign out
      </Button>
    </Card>
  );
}
