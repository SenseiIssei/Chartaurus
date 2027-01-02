import { useEffect } from "react";
import { ArrowUpCircle, X } from "lucide-react";
import { newerThanHere, releasePage, setUpdates, useUpdates, watchUpdates } from "../updates";

/** A strip under the top bar when a newer Chartaurus is out. Closed, it stays away until the next one. */
export function UpdateNote() {
  const u = useUpdates();
  useEffect(watchUpdates, []);
  const v = newerThanHere(u);
  if (!u.on || !v || v === u.hidden) return null;
  return (
    <div role="status" className="flex items-center justify-center gap-x-3 gap-y-1 border-b border-line bg-surface px-3 py-1.5 text-[13px] text-ink">
      <ArrowUpCircle size={14} aria-hidden className="shrink-0 text-accent" />
      <span className="min-w-0">
        <span className="font-semibold">{`Chartaurus ${v} is out.`}</span>{" "}
        <a href={releasePage(v)} target="_blank" rel="noreferrer noopener" className="text-accent underline">
          What is new, and download
        </a>
      </span>
      <button
        type="button"
        onClick={() => setUpdates({ hidden: v })}
        aria-label="Hide until the next version"
        title="Hide until the next version"
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-ink"
      >
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
