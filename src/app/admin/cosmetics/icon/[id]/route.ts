import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { getSessionUser, isAdmin } from "@/lib/auth";

/** Icons for unreleased cosmetics (the cosmetic table), admins only. */
export async function GET(_req: Request, ctx: RouteContext<"/admin/cosmetics/icon/[id]">) {
  if (!isAdmin(await getSessionUser())) return new Response("Not found", { status: 404 });
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id)) return new Response("Not found", { status: 404 });
  const [row] = await db.select({ icon: schema.cosmetic.icon }).from(schema.cosmetic).where(eq(schema.cosmetic.id, id));
  if (!row?.icon) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(row.icon, "base64"), {
    headers: { "content-type": "image/png", "cache-control": "private, max-age=86400" },
  });
}
