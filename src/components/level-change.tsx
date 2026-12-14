/** "+2.4%", "−0.8%", or a dash when there's nothing to compare. */
export function LevelChange({ cur, prev }: { cur: number | null | undefined; prev: number | null | undefined }) {
  if (cur == null || prev == null || !prev) return <span className="text-[var(--muted)]">—</span>;
  const p = ((cur - prev) / prev) * 100;
  if (Math.abs(p) < 0.05) return <span className="text-[var(--muted)]">0.0%</span>;
  return (
    <span className={p > 0 ? "text-[var(--up)]" : "text-[var(--down)]"}>
      {p > 0 ? "+" : "−"}
      {Math.abs(p).toFixed(1)}%
    </span>
  );
}
