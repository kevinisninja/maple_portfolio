import { SERVER_LABELS, isServer } from "@/lib/servers";
import type { DbSize, HistoryProgress, JobProgress, RunRecord, WorldStatus } from "@/lib/market/status";
import { Updated } from "./updated";

/** Admin-only: is the market job running, what did its recent runs do, and how far has history got. */
export function MarketJobCard({
  runs,
  worlds,
  progress,
  dbSize,
  now,
}: {
  runs: RunRecord[];
  worlds: WorldStatus[];
  progress: JobProgress;
  dbSize: DbSize;
  now: number;
}) {
  const last = runs[0];
  const lastAt = last ? Date.parse(last.at) : null;
  // Runs every ~15 minutes (cron-job.org): over 40 minutes quiet is worth a look.
  const stale = lastAt == null || now - lastAt > 40 * 60_000;
  const day = runs.filter((r) => now - Date.parse(r.at) < 24 * 3600_000);
  const totals = day.reduce(
    (t, r) => ({ calls: t.calls + r.calls, reads: t.reads + r.salesRead, pages: t.pages + r.backfillPages }),
    { calls: 0, reads: 0, pages: 0 },
  );
  // Backfill pace: history pages a day over the runs kept (up to the last 24h). The
  // oldest run's pages count for one run interval before it, measured from the runs
  // themselves (the cron-job.org schedule can change), 15 minutes if only one is kept.
  const interval =
    day.length > 1 ? (Date.parse(day[0].at) - Date.parse(day[day.length - 1].at)) / (day.length - 1) : 15 * 60_000;
  const spanMs = day.length ? Math.max(interval, now - Date.parse(day[day.length - 1].at) + interval) : 0;
  const pagesPerDay = spanMs ? (totals.pages * 24 * 3600_000) / spanMs : 0;
  // Errors: only the current streak (runs since the last clean one) counts as live,
  // so errors from runs before a fix don't read as a problem for the next 24 hours.
  const cleanAt = runs.findIndex((r) => r.errors.length === 0);
  const streak = cleanAt === -1 ? runs : runs.slice(0, cleanAt);
  const liveErrors = streak.reduce((n, r) => n + r.errors.length, 0);
  const lastErrorRun = runs.find((r) => r.errors.length);
  const dayErrors = day.reduce((n, r) => n + r.errors.length, 0);
  const errorNote = liveErrors
    ? `${streak.length === 1 ? "last run" : `last ${streak.length} runs`}: ${last.errors[0]}`
    : lastErrorRun
      ? `last error ${ago(now, Date.parse(lastErrorRun.at))}${dayErrors ? ` · ${dayErrors} in 24h` : ""}: ${lastErrorRun.errors[0]}`
      : "none";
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

      <div className="space-y-3">
        <ProgressBar label="Sales history back to launch · all items" p={progress.all} pagesPerDay={pagesPerDay} />
        <ProgressBar label="Equipment (with upgrade slots)" p={progress.gear} pagesPerDay={pagesPerDay} gear />
        <p className="text-xs text-[var(--muted)] tabular-nums">
          Database <span className="font-semibold text-[var(--foreground)]">{mb(dbSize.bytes)}</span>
          {" · "}
          {dbSize.tables.map((t) => `${t.name} ${mb(t.bytes)}`).join(" · ")}
        </p>
      </div>

      {last && (
        <dl className="grid gap-3 text-sm sm:grid-cols-5">
          <Stat
            label="API calls left today"
            value={last.dailyRemaining?.toLocaleString() ?? "—"}
            note={last.dailyLimit ? `of ${last.dailyLimit.toLocaleString()} a day` : undefined}
          />
          <Stat label="Last run" value={`${last.calls} calls`} note={`${last.swept} readings · ${last.salesRead} reads (${last.readPages ?? last.salesRead} pages) · ${last.backfillPages} history pages`} />
          <Stat label={`Last 24h · ${day.length} runs`} value={`${totals.calls} calls`} note={`${totals.reads} reads · ${totals.pages} history pages`} />
          <Stat
            label="Skipped / rate-limited"
            value={`${day.filter((r) => r.skipped).length} / ${day.filter((r) => r.stopped?.includes("429")).length}`}
            note="overlapped another run / hit mesos.watch's 60-a-minute limit"
            bad={day.some((r) => r.stopped?.includes("429"))}
          />
          <Stat
            label="Errors"
            value={String(liveErrors)}
            note={errorNote}
            bad={liveErrors > 0}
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

function mb(bytes: number) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** "████░░ 62% · 12,300 pages left · ~1.3 days at the last day's pace" */
function ProgressBar({ label, p, pagesPerDay, gear = false }: { label: string; p: HistoryProgress; pagesPerDay: number; gear?: boolean }) {
  const pct = Math.floor(p.pct * 1000) / 10;
  const eta = p.pagesLeft > 0 && pagesPerDay > 0 ? p.pagesLeft / pagesPerDay : null;
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">
          <span className="font-semibold">{pct}%</span>
          <span className="text-xs text-[var(--muted)]">
            {p.pagesLeft > 0
              ? ` · ~${p.pagesLeft.toLocaleString()} pages left${eta != null ? ` · ~${eta < 1 ? `${Math.max(1, Math.round(eta * 24))}h` : `${eta.toFixed(1)} days`} at the current pace` : ""}`
              : " · done"}
          </span>
        </span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-[var(--background)]">
        <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <p className="mt-1 text-xs text-[var(--muted)] tabular-nums">
        {p.itemsDone.toLocaleString()} / {p.items.toLocaleString()} {gear ? "equips" : "items"} (both worlds) done ·{" "}
        {p.itemsRead.toLocaleString()} with sales read{gear ? " (prices by roll, clean / scrolled)" : ""}
      </p>
    </div>
  );
}

/** "just now" / "12 min ago" / "5h ago" / "3d ago", measured from the page's `now`. */
function ago(now: number, at: number): string {
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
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
