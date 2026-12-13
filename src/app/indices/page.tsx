import { redirect } from "next/navigation";
import { withQuery } from "@/lib/table-sort";

/** The crate indices now live on the NX market page. */
export default async function IndicesPage(props: PageProps<"/indices">) {
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  redirect(withQuery("/nx", { server: one(sp.server), csort: one(sp.sort), cdir: one(sp.dir) }));
}
