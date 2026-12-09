import { SERVER_LABELS, isServer } from "@/lib/servers";
import type { RunRecord, WorldStatus } from "@/lib/market/status";
import { Updated } from "./updated";

/** Admin-only: is the market job running, what did its recent runs do, and how far has history got. */
export function MarketJobCard({ runs, worlds, now }: { runs: RunRecord[]; worlds: WorldStatus[]; now: number }) {
  const last = runs[0];
  const lastAt = last ? Date.parse(last.at) : null;
  // Runs every ~15 minutes (cron-job.org, GitHub as backup): over 40 minutes quiet is worth a look.
  const stale = lastAt == null || now - lastAt > 40 * 60_000;
  const day = runs.filter((r) => now - Date.parse(r.at) < 24 * 3600_000);
  const totals = day.reduce(
    (t, r) => ({ calls: t.calls + r.calls, reads: t.reads + r.salesRead, pages: t.pages + r.backfillPages }),
    { calls: 0, reads: 0, pages: 0 },
  );
  return (
    <section className="card space-y-4 border-dashed">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">
          Market job <span className="ml-1 text-xs font-normal text-[var(--muted)]">admin</span>
        </h2>
        <span className={`text-sm ${stale ? "text-[var(--down)]" : "text-[var(--up)]"}`}>
          {last ? (
            <>
              {stale ? "Not running? " : "Running · "}last run <Updated at={lastAt} />
            </>
          ) : (
            "No runs recorded yet"
          )}
        </span>
      </div>

      {last && (
        <dl className="grid gap-3 text-sm sm:grid-cols-5">
          <Stat
            label="API calls left today"
            value={last.dailyRemaining?.toLocaleString() ?? "—"}
            note={last.dailyLimit ? `of ${last.dailyLimit.toLocaleString()} a day` : undefined}
          />
          <Stat label="Last run" value={`${last.calls} calls`} note={`${last.swept} readings · ${last.salesRead} reads (${last.readPages ?? last.salesRead} pages) · ${last.backfillPages} history pages`} />
          <Stat label={`Last ${day.length} runs`} value={`${totals.calls} calls`} note={`${totals.reads} reads · ${totals.pages} history pages`} />
          <Stat
            label="Skipped / rate-limited"
            value={`${day.filter((r) => r.skipped).length} / ${day.filter((r) => r.stopped?.includes("429")).length}`}
            note="overlapped another run / hit mesos.watch's 60-a-minute limit"
            bad={day.some((r) => r.stopped?.includes("429"))}
          />
          <Stat
            label="Errors"
            value={String(day.reduce((n, r) => n + r.errors.length, 0))}
            note={last.errors[0] ?? day.find((r) => r.errors.length)?.errors[0] ?? "none"}
            bad={day.some((r) => r.errors.length)}
          />
        </dl>
      )}

      <table className="w-full text-sm">
        <thead className="text-left text-xs text-[var(--muted)]">
          <tr>
            <th className="py-1 font-normal">World</th>
            <th className="py-1 text-right font-normal">Swept this hour</th>
            <th className="py-1 text-right font-normal">Sales read</th>
            <th className="py-1 text-right font-normal">Reads due</th>
            <th className="py-1 text-right font-normal">History done / started</th>
            <th className="py-1 text-right font-normal">History pages</th>
            <th className="py-1 text-right font-normal">History from</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)] tabular-nums">
          {worlds.map((w) => (
            <tr key={w.server}>
              <td className="py-1.5">{isServer(w.server) ? SERVER_LABELS[w.server] : w.server}</td>
              <td className="py-1.5 text-right">
                {w.swept.toLocaleString()} / {w.active.toLocaleString()}
              </td>
              <td className="py-1.5 text-right">{w.salesRead.toLocaleString()}</td>
              <td className="py-1.5 text-right">{w.readsDue.toLocaleString()}</td>
              <td className="py-1.5 text-right">
                {w.backfillDone.toLocaleString()} / {(w.backfillDone + w.backfillInProgress).toLocaleString()}
              </td>
              <td className="py-1.5 text-right">{w.backfillPages.toLocaleString()}</td>
              <td className="py-1.5 text-right">{w.historyFrom ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-[var(--muted)]">
        Recent runs are kept for the last {runs.length} run{runs.length === 1 ? "" : "s"}. &quot;History done&quot; = items whose
        sales history has been pulled back to launch (Oct 6) or as far as it goes; &quot;history from&quot; = earliest stored price day.
      </p>
    </section>
  );
}

function Stat({ label, value, note, bad = false }: { label: string; value: string; note?: string; bad?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-[var(--muted)]">{label}</dt>
      <dd className={`font-semibold tabular-nums ${bad ? "text-[var(--down)]" : ""}`}>{value}</dd>
      {note && <dd className="truncate text-xs text-[var(--muted)]" title={note}>{note}</dd>}
    </div>
  );
}
