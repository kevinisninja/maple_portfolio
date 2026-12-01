export type SortDir = "asc" | "desc";

/**
 * URL-driven table sorting (?sort=<column>&dir=asc|desc).
 *
 * @param firstDir each sortable column's direction on its first click
 * @param fallback the column used when the URL names none; null keeps the
 *                 data's own order until a header is clicked
 */
export function tableSort<K extends string>(
  params: { sort?: string; dir?: string },
  firstDir: Record<K, SortDir>,
  fallback: NoInfer<K> | null = null,
) {
  const sort = params.sort && params.sort in firstDir ? (params.sort as K) : fallback;
  const dir: SortDir = params.dir === "asc" || params.dir === "desc" ? params.dir : sort ? firstDir[sort] : "desc";
  const isDefault = (k: K | null, d: SortDir) => k == null || (k === fallback && d === firstDir[k]);
  return {
    sort,
    dir,
    sign: dir === "asc" ? 1 : -1,
    /** Query params after clicking column `k`: flip if it's active, else start at its first direction. */
    next(k: K): Record<string, string> {
      const d: SortDir = k === sort ? (dir === "asc" ? "desc" : "asc") : firstDir[k];
      return isDefault(k, d) ? {} : { sort: k, dir: d };
    },
    /** Query params for the current state (to carry across links like the server switcher). */
    current: (isDefault(sort, dir) ? {} : { sort: sort!, dir }) as Record<string, string>,
  };
}

/** Build a URL from a path and params, dropping empty values. */
export function withQuery(path: string, params: Record<string, string | undefined>) {
  const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return qs ? `${path}?${qs}` : path;
}
