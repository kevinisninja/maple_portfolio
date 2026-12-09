/**
 * "12 min ago" / "5h ago" / "Dec 7, 14:05 UTC": when a price was last written.
 * The exact time is in the tooltip.
 */
export function Updated({ at, prefix = "", className = "" }: { at: number | null | undefined; prefix?: string; className?: string }) {
  if (at == null) return null;
  const exact = new Date(at).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return (
    <time suppressHydrationWarning dateTime={new Date(at).toISOString()} title={`${exact} UTC`} className={`text-xs text-[var(--muted)] ${className}`}>
      {prefix}
      {relative(at, exact)}
    </time>
  );
}

function relative(at: number, exact: string): string {
  const min = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h ago`;
  return `${exact} UTC`;
}
