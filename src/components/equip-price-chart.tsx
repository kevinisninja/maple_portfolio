"use client";

import { useState } from "react";
import { fullMesos, mesos } from "@/lib/format";
import type { EquipChart, RollBar } from "@/lib/market/roll-chart";

/**
 * Equipment price by roll.
 *
 * - Large (item page): a slots-left picker, full slots … 0, with full and 0 shown by
 *   default; values without sales stay visible but can't be picked. Full slots is
 *   the clean chart (key stat vs. base, −5 … +5); other values chart the key stat's
 *   actual value.
 * - Small (home page): Clean / Scrolled tabs, where Scrolled is fully scrolled
 *   (0 slots left).
 *
 * Every bar is labeled with its median price; hover / focus adds sales and range.
 */
export function EquipPriceChart({ data, size = "lg" }: { data: EquipChart; size?: "sm" | "lg" }) {
  return size === "sm" ? <Compact data={data} /> : <Detailed data={data} />;
}

const cleanAxis = (data: EquipChart) => `${data.stat.label} vs. base ${data.stat.base}`;

function Compact({ data }: { data: EquipChart }) {
  const [tab, setTab] = useState<"clean" | "scrolled">("clean");
  const zero = data.scrolled.find((s) => s.slots === 0 && data.tuc > 0);
  return (
    <div className="space-y-2">
      <div className="flex gap-1.5" role="tablist" aria-label="Copies">
        <Pill active={tab === "clean"} onClick={() => setTab("clean")} role="tab">
          Clean ({data.cleanSales})
        </Pill>
        <Pill active={tab === "scrolled"} onClick={() => setTab("scrolled")} role="tab">
          Scrolled · 0 slots ({zero?.sales ?? 0})
        </Pill>
      </div>
      {tab === "clean" ? (
        data.cleanSales ? (
          <Bars bars={data.clean} axis={cleanAxis(data)} height="h-28" />
        ) : (
          <Empty height="h-28">No clean sales in the last 30 days.</Empty>
        )
      ) : zero ? (
        <Bars bars={zero.bars} axis={data.stat.label} height="h-28" />
      ) : (
        <Empty height="h-28">No fully scrolled sales in the last 30 days.</Empty>
      )}
    </div>
  );
}

function Detailed({ data }: { data: EquipChart }) {
  const options = Array.from({ length: data.tuc + 1 }, (_, i) => data.tuc - i); // tuc … 0
  const byValue = new Map(data.scrolled.map((s) => [s.slots, s]));
  const hasSales = (s: number) => (s >= data.tuc ? data.cleanSales > 0 : (byValue.get(s)?.sales ?? 0) > 0);
  const [picked, setPicked] = useState<number[]>([data.tuc, 0].filter(hasSales));
  const toggle = (s: number) => setPicked((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s].sort((a, b) => b - a)));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--muted)]">
        <span className="mr-1">Slots left</span>
        {options.map((s) => {
          const enabled = hasSales(s);
          return (
            <button
              key={s}
              disabled={!enabled}
              aria-pressed={picked.includes(s)}
              onClick={() => toggle(s)}
              title={enabled ? undefined : "No sales in the last 30 days"}
              className={`min-w-7 rounded border px-1.5 py-0.5 tabular-nums ${
                !enabled
                  ? "cursor-not-allowed border-dashed border-[var(--border)] opacity-40"
                  : picked.includes(s)
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                    : "border-[var(--border)] text-[var(--foreground)] hover:border-[var(--accent)]"
              }`}
            >
              {s}
            </button>
          );
        })}
      </div>
      {picked.length === 0 && <Empty height="h-48">Pick a slots-left value with sales.</Empty>}
      {picked.map((s) => {
        const clean = s >= data.tuc;
        const sales = clean ? data.cleanSales : (byValue.get(s)?.sales ?? 0);
        return (
          <div key={s} className="space-y-1">
            <div className="text-xs text-[var(--muted)]">
              {s} slot{s === 1 ? "" : "s"} left{clean ? " (clean)" : ""} · {sales} sale{sales === 1 ? "" : "s"}
            </div>
            <Bars
              bars={clean ? data.clean : byValue.get(s)!.bars}
              axis={clean ? cleanAxis(data) : data.stat.label}
              height="h-48"
            />
          </div>
        );
      })}
    </div>
  );
}

function Pill({ active, onClick, role, children }: { active: boolean; onClick: () => void; role?: string; children: React.ReactNode }) {
  return (
    <button
      role={role}
      aria-selected={role === "tab" ? active : undefined}
      onClick={onClick}
      className={`rounded-full border px-2.5 py-0.5 text-xs ${
        active ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]" : "border-[var(--border)] hover:border-[var(--accent)]"
      }`}
    >
      {children}
    </button>
  );
}

function Empty({ height, children }: { height: string; children: React.ReactNode }) {
  return <p className={`flex items-center justify-center text-xs text-[var(--muted)] ${height}`}>{children}</p>;
}

function Bars({ bars, axis, height }: { bars: RollBar[]; axis: string; height: string }) {
  const max = Math.max(...bars.map((b) => b.median ?? 0), 1);
  const statLabel = axis.split(" vs.")[0];
  return (
    <div>
      <div className={`flex items-end gap-0.5 ${height}`} role="list" aria-label={`Median price by ${axis}`}>
        {bars.map((b) => (
          <div
            key={b.label}
            role="listitem"
            tabIndex={0}
            aria-label={b.median != null ? `${statLabel} ${b.label}: median ${fullMesos(b.median)}, ${b.sales} sales` : `${statLabel} ${b.label}: no sales`}
            className="group relative flex h-full flex-1 items-end outline-none"
          >
            {b.median != null ? (
              // Prices across rolls span ~100x, so short bars carry their value as a label.
              <div className="flex w-full flex-col items-center justify-end" style={{ height: "calc(100% - 14px)" }}>
                <span className="mb-0.5 text-[10px] leading-none whitespace-nowrap text-[var(--muted)] tabular-nums">{mesos(b.median)}</span>
                <div
                  className="w-full rounded-t-[4px] bg-[var(--series-1)] transition-opacity group-hover:opacity-80 group-focus:opacity-80"
                  style={{ height: `max(2px, ${(b.median / max) * 100}%)` }}
                />
              </div>
            ) : (
              <div className="h-px w-full bg-[var(--border)]" />
            )}
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-xs whitespace-nowrap shadow-sm group-hover:block group-focus:block">
              <div className="font-medium">
                {statLabel} {b.label}
              </div>
              {b.median != null ? (
                <div className="text-[var(--muted)]">
                  median {mesos(b.median)} · {b.sales} sale{b.sales === 1 ? "" : "s"}
                  {b.low != null && b.high != null && b.low !== b.high && (
                    <div>
                      {mesos(b.low)} – {mesos(b.high)}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[var(--muted)]">no sales</div>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-0.5 border-t border-[var(--border)] pt-1">
        {bars.map((b) => (
          <div key={b.label} className="flex-1 truncate text-center text-[10px] text-[var(--muted)] tabular-nums">
            {b.label}
          </div>
        ))}
      </div>
      <div className="mt-0.5 text-center text-[10px] text-[var(--muted)]">{axis}</div>
    </div>
  );
}
