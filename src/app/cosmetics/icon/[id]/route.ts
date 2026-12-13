import { eq } from "drizzle-orm";
import { db, schema } from "@/db";

/** Icons for unreleased cosmetics (the cosmetic table; not in the public repo). */
export async function GET(_req: Request, ctx: RouteContext<"/cosmetics/icon/[id]">) {
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id)) return new Response("Not found", { status: 404 });
  const [row] = await db.select({ icon: schema.cosmetic.icon }).from(schema.cosmetic).where(eq(schema.cosmetic.id, id));
  if (!row?.icon) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(row.icon, "base64"), {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=86400, s-maxage=604800" },
  });
}
