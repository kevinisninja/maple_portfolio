import { mesos } from "@/lib/format";
import type { PriceBucket } from "@/lib/crates";

function bandLabel(b: PriceBucket) {
  if (b.lo === 0) return `<${mesos(b.hi)}`;
  if (!Number.isFinite(b.hi)) return `${mesos(b.lo)}+`;
  return `${mesos(b.lo)}–${mesos(b.hi)}`;
}

/**
 * Histogram of current item prices by band. Pure HTML/CSS, so it renders on
 * the server; each bar shows its count (and drop rate, for crates) on hover
 * or keyboard focus.
 */
export function PriceDistribution({ buckets, showRate = false }: { buckets: PriceBucket[]; showRate?: boolean }) {
  const total = buckets.reduce((s, b) => s + b.count, 0);
  if (total === 0) return null;
  const max = Math.max(...buckets.map((b) => b.count));
  const mode = buckets.find((b) => b.count === max)!;
  const describe = (b: PriceBucket) =>
    `${bandLabel(b)} mesos: ${b.count} item${b.count === 1 ? "" : "s"}${showRate ? `, ${Number(b.rate.toFixed(2))}% of drops` : ""}`;

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Price distribution</h2>
        <span className="text-xs text-[var(--muted)]">
          {total} priced items · most common: {bandLabel(mode)}
        </span>
      </div>
      <div className="card p-4">
        <div className="flex h-40 items-end gap-0.5" role="list" aria-label="Items per price band">
          {buckets.map((b) => (
            <div
              key={b.lo}
              role="listitem"
              tabIndex={0}
              aria-label={describe(b)}
              className="group relative flex h-full flex-1 items-end outline-none"
            >
              <div
                className="w-full rounded-t-[4px] bg-[var(--series-1)] transition-opacity group-hover:opacity-80 group-focus:opacity-80"
                style={{ height: b.count ? `max(2px, ${(b.count / max) * 100}%)` : 0 }}
              />
              <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-xs whitespace-nowrap shadow-sm group-hover:block group-focus:block">
                <div className="font-medium">{bandLabel(b)}</div>
                <div className="text-[var(--muted)]">
                  {b.count} item{b.count === 1 ? "" : "s"}
                  {showRate && ` · ${Number(b.rate.toFixed(2))}% of drops`}
                </div>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-0.5 border-t border-[var(--border)] pt-1">
          {buckets.map((b) => (
            <div key={b.lo} className="flex-1 truncate text-center text-[10px] text-[var(--muted)] sm:text-xs">
              {bandLabel(b)}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
