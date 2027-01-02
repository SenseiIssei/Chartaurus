import { useState } from "react";
import { ArrowUpCircle } from "lucide-react";
import { Button, Card, Toggle } from "./ui";
import { HERE, askGitHub, newerThanHere, releasePage, setUpdates, useUpdates } from "../updates";

/** New versions: whether to ask for them, and asking now. */
export function UpdatesCard() {
  const u = useUpdates();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<"" | "newest" | "failed">("");
  const v = newerThanHere(u);

  async function look() {
    setBusy(true);
    setSaid("");
    setSaid((await askGitHub()) ? "newest" : "failed");
    setBusy(false);
  }

  return (
    <Card title="New versions" icon={ArrowUpCircle}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[15px] font-medium text-ink">Tell me about new versions</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
            Once a day Chartaurus asks GitHub whether there is a new version. GitHub sees your internet address then, like any website you open. Nothing is downloaded or installed by itself.
          </p>
        </div>
        <Toggle on={u.on} onChange={(on) => setUpdates({ on })} label="Tell me about new versions" />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button disabled={busy} onClick={() => void look()}>
          {busy ? "One moment" : "Look now"}
        </Button>
        <p role="status" className="min-w-0 text-[13px] text-muted">
          {`You have version ${HERE}.`}{" "}
          {said === "failed" ? (
            "GitHub could not be reached. Try again later."
          ) : v ? (
            <>
              {`Chartaurus ${v} is out.`}{" "}
              <a href={releasePage(v)} target="_blank" rel="noreferrer noopener" className="text-accent underline">
                What is new, and download
              </a>
            </>
          ) : (
            said === "newest" && "This is the newest version."
          )}
        </p>
      </div>
    </Card>
  );
}
