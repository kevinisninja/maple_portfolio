import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { withQuery } from "@/lib/table-sort";
import { ItemIcon } from "@/components/item-icon";
import { sql } from "drizzle-orm";
import { db } from "@/db";

export const metadata = { title: "Unreleased cosmetics · Maple Portfolio" };

type Cosmetic = { id: number; name: string; category: string; desc: string | null; icon: boolean };
const PAGE_SIZE = 240;
/** Quick filter for seasonal looks (names only, so it's approximate). */
const HOLIDAY =
  /santa|snow|christmas|xmas|maplemas|rudolph|reindeer|winter|ornament|candy cane|gingerbread|jingle|bell|elf|holly|wreath|holiday|muffler|mitten|earmuff|sled|penguin|eskimo|fur|knit|wool/i;

export default async function CosmeticsPage(props: PageProps<"/admin/cosmetics">) {
  await requireAdmin();
  // Anything that has since joined the item catalog (a crate reward, or trading) drops off.
  const res = await db.execute<Cosmetic>(sql`
    SELECT c.id, c.name, c.category, c.description AS "desc", c.icon IS NOT NULL AS icon
    FROM cosmetic c WHERE NOT EXISTS (SELECT 1 FROM item i WHERE i.game_id = c.id)
    ORDER BY c.id
  `);
  const COSMETICS = res.rows;
  const CATEGORIES = [...new Set(COSMETICS.map((c) => c.category))];
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const q = one(sp.q)?.trim() ?? "";
  const cat = CATEGORIES.includes(one(sp.cat) ?? "") ? one(sp.cat) : undefined;
  const holiday = one(sp.holiday) === "1";
  const page = Math.max(1, Number(one(sp.page)) || 1);

  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = COSMETICS.filter(
    (c) =>
      (!cat || c.category === cat) &&
      (!holiday || HOLIDAY.test(c.name)) &&
      terms.every((t) => c.name.toLowerCase().includes(t) || String(c.id) === t),
  );
  const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const shown = matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const params = { q: q || undefined, cat, holiday: holiday ? "1" : undefined };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Unreleased cosmetics</h1>
        <p className="text-sm text-[var(--muted)]">
          {COSMETICS.length.toLocaleString()} Cash Shop looks in the client dump that have never been a crate reward or
          traded on the market. New crates will most likely draw from these. Admins only.
          {!COSMETICS.length && " None uploaded yet: run npm run items:build, then scripts/upload-cosmetics.mjs."}
        </p>
      </div>

      <form action="/admin/cosmetics" className="flex flex-wrap gap-2">
        {cat && <input type="hidden" name="cat" value={cat} />}
        {holiday && <input type="hidden" name="holiday" value="1" />}
        <input
          name="q"
          defaultValue={q}
          placeholder="Search by name or ID"
          className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-sm"
        />
        <button className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent-fg)]">Search</button>
      </form>

      <nav className="flex flex-wrap gap-1.5" aria-label="Filters">
        <Chip href={withQuery("/admin/cosmetics", { ...params, holiday: holiday ? undefined : "1" })} active={holiday}>
          🎄 Holiday
        </Chip>
        <span className="mx-1 border-l border-[var(--border)]" />
        <Chip href={withQuery("/admin/cosmetics", { ...params, cat: undefined })} active={!cat}>
          All
        </Chip>
        {CATEGORIES.map((c) => (
          <Chip key={c} href={withQuery("/admin/cosmetics", { ...params, cat: c })} active={cat === c}>
            {c}
          </Chip>
        ))}
      </nav>

      <p className="text-xs text-[var(--muted)]">
        {matches.length.toLocaleString()} match{matches.length === 1 ? "" : "es"}
        {pages > 1 && ` · page ${page} of ${pages}`}
      </p>

      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
        {shown.map((c) => (
          <li key={c.id} className="card flex flex-col items-center gap-1 p-2 text-center" title={c.desc ?? undefined}>
            <span className="flex h-12 w-12 items-center justify-center rounded-md bg-[var(--background)]">
              <ItemIcon src={c.icon ? `/admin/cosmetics/icon/${c.id}` : null} size={40} />
            </span>
            <span className="line-clamp-2 text-xs font-medium">{c.name}</span>
            <span className="text-[10px] text-[var(--muted)] tabular-nums">
              {c.id} · {c.category}
            </span>
          </li>
        ))}
      </ul>

      {pages > 1 && (
        <div className="flex justify-center gap-3 text-sm">
          {page > 1 && (
            <Link href={withQuery("/admin/cosmetics", { ...params, page: String(page - 1) })} className="text-[var(--accent)] hover:underline">
              ← Previous
            </Link>
          )}
          {page < pages && (
            <Link href={withQuery("/admin/cosmetics", { ...params, page: String(page + 1) })} className="text-[var(--accent)] hover:underline">
              Next →
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "page" : undefined}
      className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
        active ? "border-[var(--accent)] bg-[var(--accent)] text-white" : "border-[var(--border)] hover:border-[var(--accent)]"
      }`}
    >
      {children}
    </Link>
  );
}
