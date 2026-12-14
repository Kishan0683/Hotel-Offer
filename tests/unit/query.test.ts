import { hotelQuery } from "../../src/validators/query";

describe("hotel query", () => {
  it("normalizes city and supports independent and inclusive bounds", () => {
    expect(
      hotelQuery.parse({ city: "  NEW   DELHI  ", minPrice: "10.50" }),
    ).toEqual({ city: "new delhi", minPrice: 10.5 });
    expect(hotelQuery.parse({ city: "mumbai", maxPrice: "0" })).toEqual({
      city: "mumbai",
      maxPrice: 0,
    });
    expect(
      hotelQuery.parse({ city: "delhi", minPrice: "15", maxPrice: "15" }),
    ).toEqual({ city: "delhi", minPrice: 15, maxPrice: 15 });
    expect(hotelQuery.parse({ city: "New York" })).toEqual({
      city: "new york",
    });
  });

  it("rounds sub-cent bounds inward while comparing the exact input range", () => {
    expect(
      hotelQuery.parse({
        city: "delhi",
        minPrice: "005340.0000000000001",
        maxPrice: "5900.009",
      }),
    ).toEqual({ city: "delhi", minPrice: 5340.01, maxPrice: 5900 });
    expect(
      hotelQuery.parse({
        city: "delhi",
        minPrice: "0." + "0".repeat(325) + "1",
      }).minPrice,
    ).toBe(0.01);
    expect(
      hotelQuery.parse({ city: "delhi", maxPrice: "100000000000000" }).maxPrice,
    ).toBe(10_000_000_000);
    expect(
      hotelQuery.parse({
        city: "delhi",
        minPrice: "15.100",
        maxPrice: "015.1",
      }),
    ).toEqual({ city: "delhi", minPrice: 15.1, maxPrice: 15.1 });
    expect(
      hotelQuery.safeParse({
        city: "delhi",
        minPrice: "5340.0000000000001",
        maxPrice: "5340",
      }).success,
    ).toBe(false);
  });

  it.each([
    {},
    { city: "" },
    { city: " " },
    { city: 23 },
    { city: "delhi{out}" },
    { city: ["delhi", "mumbai"] },
    { city: "delhi", unknown: "x" },
    { city: "delhi", minPrice: ["0", "1"] },
    { city: "delhi", minPrice: "-1" },
    { city: "delhi", minPrice: "" },
    { city: "delhi", maxPrice: "1e3" },
    { city: "delhi", maxPrice: "Infinity" },
    { city: "delhi", maxPrice: "9".repeat(500) },
    { city: "delhi", maxPrice: "10", minPrice: "11" },
  ])("rejects %j", (query) =>
    expect(hotelQuery.safeParse(query).success).toBe(false),
  );
});
