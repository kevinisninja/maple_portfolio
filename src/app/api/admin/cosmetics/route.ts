import { sql } from "drizzle-orm";
import { db } from "@/db";

type Upload = { id: number; name: string; category: string; desc: string | null; icon: string | null };

/**
 * Upload target for scripts/upload-cosmetics.mjs (same secret as the cron jobs):
 *   { items: Upload[] }   upsert a batch (keep each request well under 4.5 MB)
 *   { keep: number[] }    then delete every cosmetic not in the latest build
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const body = (await request.json()) as { items?: Upload[]; keep?: number[] };
  if (body.items?.length) {
    await db.execute(sql`
      INSERT INTO cosmetic (id, name, category, description, icon, updated_at)
      SELECT x.id, x.name, x.category, x."desc", x.icon, now()
      FROM jsonb_to_recordset(${JSON.stringify(body.items)}::jsonb)
        AS x(id int, name text, category text, "desc" text, icon text)
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category,
        description = EXCLUDED.description, icon = EXCLUDED.icon, updated_at = now()
    `);
  }
  let removed = 0;
  if (body.keep) {
    const res = await db.execute(sql`
      DELETE FROM cosmetic WHERE NOT (id = ANY(${`{${body.keep.map(Number).join(",")}}`}::int[]))
    `);
    removed = res.rowCount ?? 0;
  }
  return Response.json({ upserted: body.items?.length ?? 0, removed });
}
