"use client";

import { useMemo, useRef, useState } from "react";
import { mesos } from "@/lib/format";

type Point = { t: number; value: number };

const HOUR = 3_600_000;
const RANGES = [
  { key: "1H", ms: HOUR, label: "Past hour" },
  { key: "1D", ms: 24 * HOUR, label: "Past day" },
  { key: "7D", ms: 7 * 24 * HOUR, label: "Past week" },
  { key: "30D", ms: 30 * 24 * HOUR, label: "Past 30 days" },
] as const;
type RangeKey = (typeof RANGES)[number]["key"];

const W = 1000; // viewBox units; the SVG stretches to its container
const H = 240;
const PAD_Y = 12;

function formatTime(t: number, range: RangeKey) {
  const d = new Date(t);
  return range === "1H" || range === "1D"
    ? d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric" });
}

/**
 * Index value over the last hour / day / week / 30 days, on a time axis.
 * Points are 15-minute index readings; the line ends at the live value.
 * Hover (or arrow keys) scrubs; the change line compares against the range start.
 */
export function IndexChart({
  points,
  live,
  now,
  title,
}: {
  points: Point[];
  live: number;
  /** Server time of `live`, so server and client agree on the window. */
  now: number;
  title: string;
}) {
  const [range, setRange] = useState<RangeKey>("1D");
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const meta = RANGES.find((r) => r.key === range)!;
  const start = now - meta.ms;

  const shownPoints = useMemo(() => {
    const inside = points.filter((p) => p.t >= start && p.t < now);
    const before = points.filter((p) => p.t < start).at(-1);
    // Carry the last earlier reading in to the window's left edge, and end on the live value.
    return [...(before ? [{ t: start, value: before.value }] : []), ...inside, { t: now, value: live }];
  }, [points, start, now, live]);

  const first = shownPoints[0].value;
  const shown = hover != null ? shownPoints[hover] : shownPoints[shownPoints.length - 1];
  const diff = shown.value - first;
  const pctChange = first ? (diff / first) * 100 : null;
  const up = live >= first;
  const color = up ? "var(--up)" : "var(--down)";
  const canChart = shownPoints.length >= 2;

  const { path, area, baselineY, xs, ys } = useMemo(() => {
    const vals = shownPoints.map((p) => p.value);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (hi === lo) {
      const pad = Math.max(1, Math.abs(hi) * 0.05);
      lo -= pad;
      hi += pad;
    }
    const t0 = shownPoints[0].t;
    const span = Math.max(1, now - t0);
    const xs = shownPoints.map((p) => ((p.t - t0) / span) * W);
    const ys = shownPoints.map((p) => PAD_Y + (1 - (p.value - lo) / (hi - lo)) * (H - PAD_Y * 2));
    const path = xs.map((x, i) => `${i ? "L" : "M"}${x.toFixed(1)},${ys[i].toFixed(1)}`).join("");
    const area = xs.length > 1 ? `${path}L${W},${H}L0,${H}Z` : "";
    return { path, area, baselineY: ys[0], xs, ys };
  }, [shownPoints, now]);

  function nearest(clientX: number) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !canChart) return null;
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * W;
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
    return best;
  }

  return (
    <section aria-label={`${title} chart`}>
      <div className="text-sm text-[var(--muted)]">{title}</div>
      <div className="mt-1 text-[clamp(2.25rem,7vw,3.5rem)] leading-none font-semibold tracking-tight">
        {shown.value.toLocaleString("en-US")}
        <span className="ml-2 align-baseline text-base font-normal text-[var(--muted)]">mesos</span>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-2 text-sm">
        {pctChange == null || diff === 0 ? (
          <span className="text-[var(--muted)]">No change</span>
        ) : (
          <span className={diff > 0 ? "text-[var(--up)]" : "text-[var(--down)]"}>
            {diff > 0 ? "▲" : "▼"} {mesos(Math.abs(diff))} ({Math.abs(pctChange).toFixed(2)}%)
          </span>
        )}
        <span className="text-[var(--muted)]">{hover != null ? formatTime(shown.t, range) : meta.label}</span>
      </div>

      <div className="relative mt-6">
        {canChart ? (
          <>
            <svg
              ref={svgRef}
              viewBox={`0 0 ${W} ${H}`}
              preserveAspectRatio="none"
              className="block h-56 w-full touch-none outline-none sm:h-64"
              tabIndex={0}
              role="img"
              aria-label={`${title}, ${meta.label.toLowerCase()}: from ${first.toLocaleString()} to ${live.toLocaleString()} mesos. Use left and right arrow keys to inspect readings.`}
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
                <linearGradient id="index-fill" x1="0" y1="0" x2="0" y2="1">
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
              <path d={area} fill="url(#index-fill)" />
              <path
                d={path}
                fill="none"
                stroke={color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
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
          </>
        ) : (
          <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-[var(--border)] text-sm text-[var(--muted)] sm:h-64">
            No readings in this range yet. The index is recorded every 15 minutes while people view it.
          </div>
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
