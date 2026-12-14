"use client";

import { useMemo, useRef, useState } from "react";
import { mesos } from "@/lib/format";

type Point = { day: string; value: number };
/** How values read: an index level ("104.2") or a meso amount ("12.5M"). */
export type DailyFormat = "level" | "mesos";

const RANGES = [
  { key: "7D", days: 7, label: "Past week" },
  { key: "30D", days: 30, label: "Past 30 days" },
  { key: "All", days: Infinity, label: "Since launch" },
] as const;
type RangeKey = (typeof RANGES)[number]["key"];

const W = 1000; // viewBox units; the SVG stretches to its container
const H = 200;
const PAD_Y = 12;

const fmtDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const fmt = (v: number, format: DailyFormat) => (format === "level" ? v.toFixed(1) : mesos(Math.round(v)));

/**
 * One value per UTC day (an index level or a basket's meso value). Hover (or arrow
 * keys) scrubs; the change compares against the range start.
 */
export function DailyChart({ points, title, format, id }: { points: Point[]; title: string; format: DailyFormat; id: string }) {
  const [range, setRange] = useState<RangeKey>("All");
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const meta = RANGES.find((r) => r.key === range)!;
  // One more point than the range so "7D" compares against a week ago.
  const shownPoints = useMemo(() => (meta.days === Infinity ? points : points.slice(-(meta.days + 1))), [points, meta.days]);

  const { path, area, baselineY, xs, ys } = useMemo(() => {
    const vals = shownPoints.map((p) => p.value);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (hi === lo) {
      const pad = Math.max(1, Math.abs(hi) * 0.05);
      lo -= pad;
      hi += pad;
    }
    const n = Math.max(1, shownPoints.length - 1);
    const xs = shownPoints.map((_, i) => (i / n) * W);
    const ys = shownPoints.map((p) => PAD_Y + (1 - (p.value - lo) / (hi - lo)) * (H - PAD_Y * 2));
    const path = xs.map((x, i) => `${i ? "L" : "M"}${x.toFixed(1)},${ys[i].toFixed(1)}`).join("");
    return { path, area: xs.length > 1 ? `${path}L${W},${H}L0,${H}Z` : "", baselineY: ys[0], xs, ys };
  }, [shownPoints]);

  if (points.length < 2) {
    return (
      <section aria-label={title}>
        <div className="text-sm text-[var(--muted)]">{title}</div>
        <div className="mt-3 flex h-40 items-center justify-center rounded-lg border border-dashed border-[var(--border)] text-sm text-[var(--muted)]">
          Not enough sales history yet.
        </div>
      </section>
    );
  }

  const first = shownPoints[0].value;
  const lastPoint = shownPoints[shownPoints.length - 1];
  const shown = hover != null ? shownPoints[hover] : lastPoint;
  const diff = shown.value - first;
  const pctChange = first ? (diff / first) * 100 : 0;
  const color = lastPoint.value >= first ? "var(--up)" : "var(--down)";
  const flat = format === "level" ? Math.abs(diff) < 0.05 : Math.round(diff) === 0;

  function nearest(clientX: number) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * W;
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
    return best;
  }

  return (
    <section aria-label={`${title} chart`}>
      <div className="text-sm text-[var(--muted)]">{title}</div>
      <div className="mt-1 text-3xl leading-none font-semibold tracking-tight tabular-nums">{fmt(shown.value, format)}</div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-2 text-sm">
        {flat ? (
          <span className="text-[var(--muted)]">No change</span>
        ) : (
          <span className={diff > 0 ? "text-[var(--up)]" : "text-[var(--down)]"}>
            {diff > 0 ? "▲" : "▼"} {fmt(Math.abs(diff), format)} ({Math.abs(pctChange).toFixed(1)}%)
          </span>
        )}
        <span className="text-[var(--muted)]">{hover != null ? fmtDay(shown.day) : meta.label}</span>
      </div>

      <div className="relative mt-4">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="block h-40 w-full touch-none outline-none sm:h-48"
          tabIndex={0}
          role="img"
          aria-label={`${title}, ${meta.label.toLowerCase()}: from ${fmt(first, format)} to ${fmt(lastPoint.value, format)}. Use left and right arrow keys to inspect days.`}
          onPointerMove={(e) => setHover(nearest(e.clientX))}
          onPointerDown={(e) => setHover(nearest(e.clientX))}
          onPointerLeave={() => setHover(null)}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const last = shownPoints.length - 1;
            setHover(Math.min(last, Math.max(0, (hover ?? last) + (e.key === "ArrowRight" ? 1 : -1))));
          }}
        >
          <defs>
            <linearGradient id={`daily-fill-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.18} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <line
            x1={0}
            x2={W}
            y1={baselineY}
            y2={baselineY}
            stroke="var(--muted)"
            strokeOpacity={0.5}
            strokeDasharray="2 6"
            vectorEffect="non-scaling-stroke"
          />
          <path d={area} fill={`url(#daily-fill-${id})`} />
          <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          {hover != null && (
            <line x1={xs[hover]} x2={xs[hover]} y1={0} y2={H} stroke="var(--muted)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {hover != null && (
          <span
            className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--card)]"
            style={{ left: `${(xs[hover] / W) * 100}%`, top: `${(ys[hover] / H) * 100}%`, background: color }}
          />
        )}
      </div>

      <div className="mt-3 flex gap-1 border-b border-[var(--border)]" role="tablist" aria-label="Time range">
        {RANGES.map((r) => (
          <button
            key={r.key}
            role="tab"
            aria-selected={r.key === range}
            onClick={() => {
              setRange(r.key);
              setHover(null);
            }}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              r.key === range ? "" : "border-transparent text-[var(--muted)] hover:text-[var(--foreground)]"
            }`}
            style={r.key === range ? { borderColor: color } : undefined}
          >
            {r.key}
          </button>
        ))}
      </div>
    </section>
  );
}
