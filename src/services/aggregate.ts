import type { Offer, Winner } from "../types/hotels";

export const normalizeName = (name: string): string =>
  name.trim().replace(/\s+/g, " ").toLowerCase();

const compareText = (left: string, right: string): number =>
  left < right ? -1 : Number(left > right);

export function bestOffers(offers: Offer[]): Winner[] {
  const winners = new Map<string, Winner>();
  for (const offer of offers) {
    const normalizedName = normalizeName(offer.name);
    const current = winners.get(normalizedName);
    if (
      !current ||
      (offer.price - current.price ||
        current.commissionPct - offer.commissionPct ||
        compareText(offer.supplier, current.supplier)) < 0
    ) {
      winners.set(normalizedName, { ...offer, normalizedName });
    }
  }
  return [...winners.values()].sort(
    (left, right) =>
      left.price - right.price ||
      compareText(left.normalizedName, right.normalizedName),
  );
}
