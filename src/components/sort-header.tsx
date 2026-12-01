import Link from "next/link";
import type { SortDir } from "@/lib/table-sort";

/** A table header cell that sorts by its column when clicked; the active column shows ▲/▼. */
export function SortHeader({
  label,
  href,
  active,
  dir,
  numeric = false,
  className = "",
}: {
  label: string;
  href: string;
  active: boolean;
  dir: SortDir;
  numeric?: boolean;
  className?: string;
}) {
  return (
    <th
      className={`${numeric ? "num" : ""} ${className}`}
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <Link
        href={href}
        scroll={false}
        className={`inline-flex items-center gap-1 hover:text-[var(--foreground)] ${active ? "text-[var(--foreground)]" : ""}`}
      >
        {label}
        <span aria-hidden className={active ? "" : "opacity-0"}>
          {active && dir === "asc" ? "▲" : "▼"}
        </span>
      </Link>
    </th>
  );
}
