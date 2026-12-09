import Link from "next/link";
import { getNxMarket } from "@/lib/nx-market";
import { fullMesos, mesos, nxRatio } from "@/lib/format";
import { SERVER_LABELS, type Server } from "@/lib/servers";

/** Front-page card: what an Aurora crate and a Palette cost in stamps, and what NX is worth. */
export async function NxSummary({ server }: { server: Server }) {
  const m = await getNxMarket(server);
  const aurora = m.stampCost(20);
  const palette = m.stampCost(5);
  const crate = m.rows.find((r) => r.gameId === 5222000);
  const tiles = [
    { label: "Aurora crate (20 stamps)", value: aurora, note: "20 cheapest crate rewards", href: "/indices/aurora" },
    { label: "Palette (5 stamps)", value: palette, note: "5 cheapest crate rewards" },
    { label: "Mystery Fashion Crate", value: crate?.price ?? null, note: crate?.perNx ? `NX:mesos ${nxRatio(crate.perNx)}` : undefined },
    { label: "NX : mesos", value: m.medianPerNx, note: "median over Cash Shop items", ratio: true },
  ];
  return (
    <section className="card space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">NX market · {SERVER_LABELS[server]}</h2>
        <Link href={`/nx?server=${server}`} className="text-sm text-[var(--accent)] hover:underline">
          All NX prices →
        </Link>
      </div>
      <dl className="grid gap-3 sm:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label}>
            <dt className="text-xs text-[var(--muted)]">
              {"href" in t && t.href ? (
                <Link href={t.href} className="hover:underline">
                  {t.label}
                </Link>
              ) : (
                t.label
              )}
            </dt>
            <dd className="text-lg font-semibold tabular-nums" title={t.value != null ? fullMesos(t.value) : undefined}>
              {t.value == null ? "—" : t.ratio ? nxRatio(t.value) : mesos(t.value)}
            </dd>
            {t.note && <dd className="text-xs text-[var(--muted)]">{t.note}</dd>}
          </div>
        ))}
      </dl>
    </section>
  );
}
