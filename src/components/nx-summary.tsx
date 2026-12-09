import Link from "next/link";
import { getNxMarket } from "@/lib/nx-market";
import { fullMesos, mesos } from "@/lib/format";
import { SERVER_LABELS, type Server } from "@/lib/servers";

/** Front-page card: what an Aurora crate and a Palette cost in stamps, and what NX is worth. */
export async function NxSummary({ server }: { server: Server }) {
  const m = await getNxMarket(server);
  const aurora = m.stampCost(20);
  const palette = m.stampCost(5);
  const crate = m.rows.find((r) => r.gameId === 5222000);
  const tiles = [
    { label: "Aurora crate (20 stamps)", value: aurora, note: "20 cheapest crate rewards" },
    { label: "Palette (5 stamps)", value: palette, note: "5 cheapest crate rewards" },
    { label: "Mystery Fashion Crate", value: crate?.price ?? null, note: crate?.perNx ? `${Math.round(crate.perNx)} mesos per NX` : undefined },
    { label: "1 NX ≈", value: m.medianPerNx != null ? Math.round(m.medianPerNx) : null, note: "median over Cash Shop items", raw: true },
  ];
  return (
    <section className="card space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">NX market · {SERVER_LABELS[server]}</h2>
        <Link href="/nx" className="text-sm text-[var(--accent)] hover:underline">
          All NX prices →
        </Link>
      </div>
      <dl className="grid gap-3 sm:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label}>
            <dt className="text-xs text-[var(--muted)]">{t.label}</dt>
            <dd className="text-lg font-semibold tabular-nums" title={t.value != null ? fullMesos(t.value) : undefined}>
              {t.value == null ? "—" : t.raw ? `${t.value.toLocaleString()} mesos` : mesos(t.value)}
            </dd>
            {t.note && <dd className="text-xs text-[var(--muted)]">{t.note}</dd>}
          </div>
        ))}
      </dl>
    </section>
  );
}
