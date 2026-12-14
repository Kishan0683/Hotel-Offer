import type { Supplier, SupplierHotel } from "../types/hotels";

const mock: Record<Supplier, Record<string, SupplierHotel[]>> = {
  A: {
    delhi: [
      {
        hotelId: "a1",
        name: "Holtin",
        price: 6000,
        city: "delhi",
        commissionPct: 10,
      },
      {
        hotelId: "a2",
        name: "Radison",
        price: 5900,
        city: "delhi",
        commissionPct: 13,
      },
      {
        hotelId: "a3",
        name: "Taj",
        price: 8500,
        city: "delhi",
        commissionPct: 15,
      },
    ],
    mumbai: [
      {
        hotelId: "a4",
        name: "Harbour View",
        price: 6400,
        city: "mumbai",
        commissionPct: 14,
      },
      {
        hotelId: "a5",
        name: "Sea Palace",
        price: 5300,
        city: "mumbai",
        commissionPct: 11,
      },
    ],
  },
  B: {
    delhi: [
      {
        hotelId: "b1",
        name: "Holtin",
        price: 5340,
        city: "delhi",
        commissionPct: 20,
      },
      {
        hotelId: "b2",
        name: "Radison",
        price: 6500,
        city: "delhi",
        commissionPct: 18,
      },
      {
        hotelId: "b3",
        name: "Marriott",
        price: 7200,
        city: "delhi",
        commissionPct: 12,
      },
    ],
    mumbai: [
      {
        hotelId: "b4",
        name: "Harbour View",
        price: 6100,
        city: "mumbai",
        commissionPct: 16,
      },
      {
        hotelId: "b5",
        name: "Marine Suites",
        price: 7500,
        city: "mumbai",
        commissionPct: 13,
      },
    ],
  },
};

export const mockHotels = (
  supplier: Supplier,
  city: string,
): SupplierHotel[] =>
  Object.hasOwn(mock[supplier], city) ? (mock[supplier][city] ?? []) : [];
