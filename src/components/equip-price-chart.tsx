"use client";

import { useState } from "react";
import { fullMesos, mesos } from "@/lib/format";
import type { EquipChart, RollBar } from "@/lib/market/roll-chart";

/**
 * Equipment price by roll. Clean tab: median price by how far the key stat rolled
 * from base (−5 … +5). Scrolled tab: one chart per slots-left value (full slots and
 * 0 shown by default), median price by the key stat's value.
 * Bars show sales and the low–high range on hover / focus.
 */
export function EquipPriceChart({ data, size = "lg" }: { data: EquipChart; size?: "sm" | "lg" }) {
  const [tab, setTab] = useState<"clean" | "scrolled">("clean");
  const available = data.scrolled.map((s) => s.slots);
  const defaults = [data.tuc, 0].filter((s) => available.includes(s));
  const [slots, setSlots] = useState<number[]>(defaults.length ? defaults : available.slice(0, 1));
  const toggle = (s: number) => setSlots((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s].sort((a, b) => b - a)));
  const sm = size === "sm";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Copies">
        {(["clean", "scrolled"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-full border px-2.5 py-0.5 text-xs ${
              tab === t ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]" : "border-[var(--border)] hover:border-[var(--accent)]"
            }`}
          >
            {t === "clean" ? `Clean (${data.cleanSales})` : `Scrolled (${data.scrolled.reduce((n, s) => n + (s.slots < data.tuc ? s.sales : 0), 0)})`}
          </button>
        ))}
        {tab === "scrolled" && (
          <span className="ml-1 flex flex-wrap items-center gap-1 text-xs text-[var(--muted)]">
            slots left:
            {data.scrolled.map((s) => (
              <button
                key={s.slots}
                aria-pressed={slots.includes(s.slots)}
                onClick={() => toggle(s.slots)}
                className={`rounded border px-1.5 tabular-nums ${
                  slots.includes(s.slots) ? "border-[var(--series-1)] text-[var(--foreground)]" : "border-[var(--border)] opacity-60"
                }`}
              >
                {s.slots}
              </button>
            ))}
          </span>
        )}
      </div>

      {tab === "clean" ? (
        data.cleanSales ? (
          <Bars bars={data.clean} axis={`${data.stat.label} vs. base ${data.stat.base}`} sm={sm} />
        ) : (
          <Empty sm={sm}>No clean sales in the last 30 days.</Empty>
        )
      ) : slots.length ? (
        data.scrolled
          .filter((s) => slots.includes(s.slots))
          .map((s) => (
            <div key={s.slots}>
              <div className="text-xs text-[var(--muted)]">
                {s.slots} slot{s.slots === 1 ? "" : "s"} left{s.slots >= data.tuc ? " (clean)" : ""} · {s.sales} sale{s.sales === 1 ? "" : "s"}
              </div>
              <Bars bars={s.bars} axis={data.stat.label} sm={sm} />
            </div>
          ))
      ) : (
        <Empty sm={sm}>{available.length ? "Pick a slots-left value." : "No scrolled sales in the last 30 days."}</Empty>
      )}
    </div>
  );
}

function Empty({ sm, children }: { sm: boolean; children: React.ReactNode }) {
  return <p className={`flex items-center justify-center text-xs text-[var(--muted)] ${sm ? "h-20" : "h-40"}`}>{children}</p>;
}

function Bars({ bars, axis, sm }: { bars: RollBar[]; axis: string; sm: boolean }) {
  const max = Math.max(...bars.map((b) => b.median ?? 0), 1);
  return (
    <div>
      <div className={`flex items-end gap-0.5 ${sm ? "h-20" : "h-48"}`} role="list" aria-label={`Median price by ${axis}`}>
        {bars.map((b) => (
          <div
            key={b.label}
            role="listitem"
            tabIndex={0}
            aria-label={b.median != null ? `${b.label}: median ${fullMesos(b.median)}, ${b.sales} sales` : `${b.label}: no sales`}
            className="group relative flex h-full flex-1 items-end outline-none"
          >
            {b.median != null ? (
              // Large charts label each bar: prices across rolls span 100x, so short bars need their value.
              <div className="flex w-full flex-col items-center justify-end" style={{ height: sm ? "100%" : "calc(100% - 14px)" }}>
                {!sm && <span className="mb-0.5 text-[10px] leading-none text-[var(--muted)] tabular-nums">{mesos(b.median)}</span>}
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
                {axis.split(" vs.")[0]} {b.label}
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
      {!sm && <div className="mt-0.5 text-center text-[10px] text-[var(--muted)]">{axis}</div>}
    </div>
  );
}
