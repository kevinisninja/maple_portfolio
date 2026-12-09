import { isAdmin } from "@/lib/auth";

/**
 * Who can see the market detail behind a price: per-day source and volume, and
 * the per-copy (roll) sales history of equipment. Admins only for now; this is the
 * one place to widen it to premium members later.
 */
export function canViewMarketDetail(user: { email: string } | null): boolean {
  return isAdmin(user);
}
