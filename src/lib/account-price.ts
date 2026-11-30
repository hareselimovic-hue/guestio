import { prisma } from "@/lib/prisma";
import { calculateAccountPrice, type AccountPrice } from "@/lib/pricing";
import { getUserWorkspaceIds, getWorkspaceMemberUserIds, propertyAccessWhere } from "@/lib/workspace";

/**
 * What this account pays per month right now: apartments by count, each hotel by its rooms
 * (= room links in the hotel panel). Ready-made (prospect) guides are never billed.
 */
/**
 * One-off exception (Haris, 2026-11-30): ASEA Property Management pays 59,90 KM for its 10 apartments
 * (5,99/apt.) instead of the Standard tier. NOT a rule for anyone else, and only for exactly this
 * account shape: if their property count changes, the normal price applies again.
 */
const PRICE_EXCEPTIONS: Record<string, { apartments: number; total: number; tierName: string; perProperty: number }> = {
  pGKKU3EYb1b73rhWBVsjWRXl1MR86peu: { apartments: 10, total: 59.9, tierName: "Pro", perProperty: 5.99 },
};

export async function getAccountPrice(userId: string): Promise<AccountPrice> {
  const price = await getStandardAccountPrice(userId);
  const ex = PRICE_EXCEPTIONS[userId];
  if (ex && price.hotels.length === 0 && price.apartments?.propertyCount === ex.apartments) {
    return {
      ...price,
      total: ex.total,
      label: `${ex.tierName} (${ex.apartments} apt.)`,
      apartments: { tierName: ex.tierName, pricePerProperty: ex.perProperty, propertyCount: ex.apartments, total: ex.total },
    };
  }
  return price;
}

async function getStandardAccountPrice(userId: string): Promise<AccountPrice> {
  const [wsIds, memberUserIds] = await Promise.all([getUserWorkspaceIds(userId), getWorkspaceMemberUserIds(userId)]);
  const where = { AND: [propertyAccessWhere(userId, wsIds, memberUserIds), { prospectToken: null }] };
  const [apartmentCount, hotels] = await Promise.all([
    prisma.property.count({ where: { AND: [where, { kind: { not: "HOTEL" } }] } }),
    prisma.property.findMany({
      where: { AND: [where, { kind: "HOTEL" }] },
      select: { _count: { select: { guests: { where: { roomNumber: { not: null } } } } } },
    }),
  ]);
  return calculateAccountPrice(apartmentCount, hotels.map((h) => h._count.guests));
}
