/**
 * Pre-release: /markets is unlisted (no nav link) and kept out of search engines until
 * the sales backfill finishes and the indices get their full rebuild from launch.
 * At release, delete this file and add the "Markets" link back to the nav.
 */
export const metadata = { robots: { index: false, follow: false } };

export default function MarketsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
