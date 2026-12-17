import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { getItemHistories, latestPrices } from "@/lib/portfolio";
import { resolveServer } from "@/lib/viewer";
import { formatStat, STAT_LABELS, TAB_LABELS } from "@/lib/catalog";
import { fullMesos, mesos } from "@/lib/format";
import { todayUtc } from "@/lib/dates";
import { SERVER_LABELS } from "@/lib/servers";
import { ItemIcon } from "@/components/item-icon";
import { ServerTabs } from "@/components/server-tabs";
import { Updated } from "@/components/updated";
import { PortfolioHero } from "@/components/portfolio-hero";
import { AddHoldingForm } from "@/components/holding-forms";
import { RemoveItemButton } from "@/components/remove-item-button";
import { isAdmin } from "@/lib/auth";
import { restoreItem } from "@/app/actions";
import { describeRoll, getMarketState, getPriceData, groupRolls, parseRollFilter, searchRolls, type MarketView } from "@/lib/market/queries";
import { priceStatsFor } from "@/lib/market/price-stats";
import { canViewMarketDetail } from "@/lib/access";
import { PriceDataTable, RollSearch } from "@/components/market-detail";
import { EquipPriceChart } from "@/components/equip-price-chart";
import { CHART_DAYS, getEquipCharts } from "@/lib/market/roll-chart";
import { refreshIfStale } from "@/lib/market/sync";
import { ListingsNote } from "@/components/market-widgets";

async function loadItem(idParam: string) {
  const id = Number(idParam);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.query.item.findFirst({ where: eq(schema.item.id, id) }) ?? null;
}

export async function generateMetadata(props: PageProps<"/items/[id]">) {
  const it = await loadItem((await props.params).id);
  return { title: it ? `${it.name} · Maple Portfolio` : "Item not found" };
}

export default async function ItemPage(props: PageProps<"/items/[id]">) {
  const it = await loadItem((await props.params).id);
  if (!it) notFound();
  const sp = await props.searchParams;
  const serverParam = Array.isArray(sp.server) ? sp.server[0] : sp.server;
  const { server, user } = await resolveServer(serverParam);
  const admin = isAdmin(user);
  if (it.hidden && !admin) notFound();

  // A viewed item is at most 15 minutes stale: re-sweep it first if it's older (one call).
  try {
    await refreshIfStale(it.id, server);
  } catch (err) {
    console.warn("[market] on-demand refresh failed", err);
  }

  const today = todayUtc();
  const [prices, histories, held, holderCount, market] = await Promise.all([
    latestPrices(server, today),
    getItemHistories(server, [it.id], 3650),
    user
      ? db.query.holding.findFirst({ where: and(eq(schema.holding.userId, user.id), eq(schema.holding.itemId, it.id)) })
      : null,
    admin ? db.$count(schema.holding, eq(schema.holding.itemId, it.id)) : 0,
    getMarketState(it.id, server),
  ]);
  const isGearWithSlots = (it.stats?.tuc ?? 0) > 0;
  // Market detail: per-day sources and volume, and equipment roll search.
  const detail = canViewMarketDetail(user);
  // Wands, staffs…: only the stats that set the price are searched and grouped by.
  const priceStats = isGearWithSlots ? priceStatsFor(it.category) : null;
  const rollFilter = parseRollFilter(sp, priceStats);
  const searched = Object.keys(rollFilter.min).length + Object.keys(rollFilter.max).length > 0;
  const rollChart = isGearWithSlots ? (await getEquipCharts(server, [it.id])).get(it.id) : undefined;
  const [priceData, rolls] = detail
    ? await Promise.all([
        getPriceData(it.id, server),
        isGearWithSlots && searched ? searchRolls(it.id, server, rollFilter, { keys: priceStats }) : null,
      ])
    : [null, null];
  const current = prices.get(it.id);
  const history = (histories.get(it.id) ?? []).map((p) => ({ day: p.day, value: p.price }));
  // jsonb doesn't preserve key order, so present stats in STAT_LABELS order (requirements first).
  const statOrder = Object.keys(STAT_LABELS);
  const stats = Object.entries(it.stats ?? {})
    .filter(([k]) => STAT_LABELS[k])
    .sort(([a], [b]) => statOrder.indexOf(a) - statOrder.indexOf(b));

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_320px]">
      <div className="min-w-0 space-y-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="flex h-20 w-20 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--card)]">
              <ItemIcon src={it.iconUrl} size={64} />
            </span>
            <div>
              <h1 className="text-2xl font-semibold">{it.name}</h1>
              <p className="text-sm text-[var(--muted)]">
                {[it.tab && TAB_LABELS[it.tab as keyof typeof TAB_LABELS], it.category]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {it.feedStatus !== "active" && (
                <span className="mt-1 mr-1 inline-block rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--muted)]">
                  {it.feedStatus === "untradeable" ? "Not traded" : "No trades yet"}
                </span>
              )}
              {!it.tradeable && (
                <span className="mt-1 inline-block rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--muted)]">
                  Untradeable
                </span>
              )}
            </div>
          </div>
          <ServerTabs server={server} base={`/items/${it.id}`} />
        </div>

        {current ? (
          <div className="space-y-1">
            <PortfolioHero
              history={history}
              liveTotal={current.price}
              today={today}
              title={`Price · ${SERVER_LABELS[server]}`}
              emptyText="Price history appears here after a second day of prices."
            />
            <Updated at={current.updatedAt} prefix="Price updated " className="block" />
            {market?.listingHistoryFrom && history.some((p) => p.day < market.listingHistoryFrom!) && (
              <p className="text-xs text-[var(--muted)]">
                Price = lowest listing from {market.listingHistoryFrom}; earlier days are median sale prices.
              </p>
            )}
          </div>
        ) : (
          <div className="card text-sm text-[var(--muted)]">No price on {SERVER_LABELS[server]} yet.</div>
        )}

        {market && <MarketSection market={market} gear={isGearWithSlots} priceStats={priceStats} />}

        {rollChart && (
          <section className="space-y-2">
            <div className="flex items-baseline justify-between">
              <h2 className="font-semibold">Price by roll</h2>
              <span className="text-xs text-[var(--muted)]">median sale price · last {CHART_DAYS} days</span>
            </div>
            <div className="card p-4">
              <EquipPriceChart data={rollChart} />
            </div>
          </section>
        )}

        {priceData && <PriceDataTable rows={priceData} gear={isGearWithSlots} />}

        {detail && isGearWithSlots && (
          <RollSearch
            action={`/items/${it.id}`}
            hidden={serverParam ? { server: serverParam } : {}}
            filter={rollFilter}
            daily={rolls?.daily ?? []}
            matches={rolls?.matches ?? []}
            totalSales={rolls?.totalSales ?? 0}
            searched={searched}
            fields={priceStats}
          />
        )}

        {(stats.length > 0 || it.description || !!it.npcPrice) && (
          <section className="grid gap-8 sm:grid-cols-2">
            {stats.length > 0 && (
              <div>
                <h2 className="mb-2 font-semibold">Stats</h2>
                <dl className="divide-y divide-[var(--border)] text-sm">
                  {stats.map(([k, v]) => (
                    <div key={k} className="flex justify-between py-1.5">
                      <dt className="text-[var(--muted)]">{STAT_LABELS[k]}</dt>
                      <dd className="tabular-nums">{formatStat(k, v)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            <div className="space-y-4">
              {it.description && (
                <div>
                  <h2 className="mb-2 font-semibold">Description</h2>
                  <p className="text-sm whitespace-pre-line text-[var(--muted)]">{it.description}</p>
                </div>
              )}
              {it.npcPrice ? (
                <div className="flex justify-between border-t border-[var(--border)] pt-3 text-sm">
                  <span className="text-[var(--muted)]">NPC sell price</span>
                  <span className="tabular-nums">{it.npcPrice.toLocaleString()} mesos</span>
                </div>
              ) : null}
            </div>
          </section>
        )}
      </div>

      <aside className="space-y-6 lg:sticky lg:top-6 lg:self-start">
        {it.hidden && (
          <section className="card space-y-3 border-[var(--down)]">
            <p className="text-sm">This item has been removed from the site. Only admins can see this page.</p>
            <form action={restoreItem}>
              <input type="hidden" name="itemId" value={it.id} />
              <button className="btn-primary w-full">Restore item</button>
            </form>
          </section>
        )}
        {held && current && (
          <section className="card space-y-1">
            <h2 className="font-semibold">Your position</h2>
            <div className="text-2xl font-semibold" title={fullMesos(held.quantity * current.price)}>
              {mesos(held.quantity * current.price)}
            </div>
            <div className="text-sm text-[var(--muted)]">
              {held.quantity.toLocaleString()} × {mesos(current.price)}
            </div>
          </section>
        )}
        {user ? (
          it.tradeable &&
          !it.hidden && (
            <section className="card">
              <h2 className="mb-3 font-semibold">Add to portfolio</h2>
              <AddHoldingForm
                initial={{ id: it.id, gameId: it.gameId, name: it.name, category: it.category, iconUrl: it.iconUrl }}
              />
            </section>
          )
        ) : (
          <p className="card text-sm text-[var(--muted)]">Sign in to add this to your portfolio.</p>
        )}
        {admin && !it.hidden && (
          <section className="card space-y-2">
            <h2 className="font-semibold">Admin</h2>
            <p className="text-xs text-[var(--muted)]">
              Removing hides it from search and pickers and takes it out of every portfolio.
            </p>
            <RemoveItemButton itemId={it.id} name={it.name} holders={holderCount} />
          </section>
        )}
        <Link href="/items" className="block text-center text-sm text-[var(--accent)] hover:underline">
          ← All items
        </Link>
      </aside>
    </div>
  );
}

function ago(d: Date | null): string {
  if (!d) return "never";
  const m = Math.round((Date.now() - d.getTime()) / 60000);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)} days ago`;
}

function span(seconds: number | null): string {
  if (seconds == null) return "";
  const h = seconds / 3600;
  return h < 1 ? "the last hour" : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)} days`;
}

/** How the price was found, plus the live listing view and (equipment) prices by roll. */
function MarketSection({ market, gear, priceStats }: { market: MarketView; gear: boolean; priceStats: string[] | null }) {
  const cells: { label: string; value: number | null; note?: string; listings?: boolean }[] = [
    {
      label: gear ? "Recent sales · clean" : "Recent sales",
      value: market.recentPrice,
      note: market.recentSales ? `median of ${market.recentSales} sale${market.recentSales === 1 ? "" : "s"} over ${span(market.recentSpanS)}` : undefined,
    },
    ...(gear ? [{ label: "Recent sales · scrolled", value: market.recentScrolled, note: "slots used" }] : []),
    { label: "Lowest listing", value: market.lowest, listings: true },
    ...(!gear ? [{ label: "7-day median", value: market.median7d, note: market.sales7d != null ? `${market.sales7d.toLocaleString()} sales` : undefined }] : []),
  ];
  const rolls = groupRolls(market.rolls ?? [], priceStats);
  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between">
        <h2 className="font-semibold">Market</h2>
        <span className="text-xs text-[var(--muted)]">
          listings {ago(market.readingAt)} · sales {ago(market.lastSyncAt)} · mesos.watch
        </span>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3">
        {cells.map((c) => (
          <div key={c.label} className="card p-3">
            <dt className="text-xs text-[var(--muted)]">{c.label}</dt>
            <dd className="text-lg font-semibold tabular-nums" title={c.value != null ? fullMesos(c.value) : undefined}>
              {c.value != null ? mesos(c.value) : <span className="text-[var(--muted)]">—</span>}
            </dd>
            {c.listings ? (
              <dd className="text-xs text-[var(--muted)]">
                <ListingsNote now={market.listings} prev={market.listingsDayAgo} />
              </dd>
            ) : (
              c.note && <dd className="text-xs text-[var(--muted)]">{c.note}</dd>
            )}
          </div>
        ))}
      </dl>
      {gear && rolls.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Recent sales by roll</h3>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-[var(--muted)]">
              <tr>
                <th className="py-1 font-normal">Copy</th>
                <th className="py-1 text-right font-normal">Sales</th>
                <th className="py-1 text-right font-normal">Median</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rolls.map((r, i) => (
                <tr key={i}>
                  <td className="py-1.5">
                    <span className={r.grade === "clean" ? "" : "text-[var(--accent)]"}>{describeRoll(r.stats)}</span>
                    {r.grade === "clean" && <span className="ml-2 text-xs text-[var(--muted)]">clean</span>}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{r.sales}</td>
                  <td className="py-1.5 text-right tabular-nums" title={fullMesos(r.median)}>{mesos(r.median)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-[var(--muted)]">From the latest {rolls.reduce((s, r) => s + r.sales, 0)} sales read. Clean = no upgrade slots used.</p>
        </div>
      )}
    </section>
  );
}
