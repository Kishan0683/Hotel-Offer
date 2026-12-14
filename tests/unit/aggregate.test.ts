import { bestOffers } from "../../src/services/aggregate";
import type { Offer } from "../../src/types/hotels";

const a: Offer = {
  hotelId: "a1",
  supplier: "A",
  name: "Holtin",
  price: 6000,
  commissionPct: 10,
  city: "delhi",
};
const b: Offer = {
  ...a,
  hotelId: "b1",
  supplier: "B",
  name: "  HOLTIN  ",
  price: 5340,
  commissionPct: 20,
};

it("uses the cheapest raw price, winning spelling and commission, and both unique hotels", () => {
  const offers: Offer[] = [
    a,
    b,
    { ...a, hotelId: "a2", name: "Taj", price: 8500 },
    { ...b, hotelId: "b2", name: "Marriott", price: 7200 },
    { ...b, hotelId: "b3", name: "Taj", price: 8600, commissionPct: 100 },
  ];
  expect(bestOffers(offers)).toEqual([
    { ...b, normalizedName: "holtin" },
    { ...offers[3], normalizedName: "marriott" },
    { ...offers[2], normalizedName: "taj" },
  ]);
});

it("matches repeated whitespace and case without fuzzy matching", () => {
  expect(
    bestOffers([
      { ...a, name: " Sea Palace " },
      { ...b, name: "SEA\t  Palace" },
      { ...a, name: "Sea Palaces" },
    ]).map((hotel) => hotel.name),
  ).toEqual(["SEA\t  Palace", "Sea Palaces"]);
});

it("breaks ties using commission, supplier and normalized name", () => {
  const equal = { ...b, price: a.price, commissionPct: a.commissionPct };
  const highCommission = { ...equal, commissionPct: 21 };
  expect(bestOffers([a, equal])[0]?.supplier).toBe("A");
  expect(bestOffers([equal, a])[0]?.supplier).toBe("A");
  expect(bestOffers([a, highCommission])[0]?.supplier).toBe("B");
  expect(bestOffers([highCommission, a])[0]?.supplier).toBe("B");
  expect(
    bestOffers([
      { ...a, name: "Zeta" },
      { ...a, name: "Alpha" },
    ]).map((h) => h.name),
  ).toEqual(["Alpha", "Zeta"]);
  expect(
    bestOffers([
      { ...a, name: "Alpha" },
      { ...a, name: "Zeta" },
    ]).map((h) => h.name),
  ).toEqual(["Alpha", "Zeta"]);
});

it("accepts an empty snapshot", () => {
  expect(bestOffers([])).toEqual([]);
});
