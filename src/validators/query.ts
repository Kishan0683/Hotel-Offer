import { z } from "zod";
import { normalizeName } from "../services/aggregate";

export const cityValue = z
  .string({
    error: (issue) =>
      issue.input === undefined
        ? "city is required"
        : "city must occur once as text",
  })
  .transform(normalizeName)
  .pipe(
    z
      .string()
      .min(1)
      .max(80)
      .regex(/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u, "Invalid city name"),
  );

const price = z
  .string({ error: "Each price parameter must occur once as text" })
  .regex(/^\d+(?:\.\d+)?$/, "Price must be a non-negative decimal")
  .refine(
    (value) => Number.isFinite(Number(value)),
    "Price is outside the supported range",
  )
  .transform((value) => value.replace(/^0+(?=\d)/, ""));

function comparePrices(left: string, right: string): number {
  const [leftWhole = "0", leftFraction = ""] = left.split(".");
  const [rightWhole = "0", rightFraction = ""] = right.split(".");
  const wholeOrder =
    leftWhole.length - rightWhole.length ||
    (leftWhole < rightWhole ? -1 : Number(leftWhole > rightWhole));
  if (wholeOrder) return wholeOrder;
  const width = Math.max(leftFraction.length, rightFraction.length);
  const lhs = leftFraction.padEnd(width, "0");
  const rhs = rightFraction.padEnd(width, "0");
  return lhs < rhs ? -1 : Number(lhs > rhs);
}

// Stored prices have two decimal places. Round each bound inward before passing it to Redis.
function scoreBound(
  price: string | undefined,
  lower: boolean,
): number | undefined {
  if (price === undefined) return undefined;
  const [whole = "0", fraction = ""] = price.split(".");
  if (whole.length > 10) return 10_000_000_000;
  const cents =
    Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, "0"));
  const increment = lower && /[1-9]/.test(fraction.slice(2));
  return (cents + Number(increment)) / 100;
}

export const cityQuery = z.object({ city: cityValue }).strict();

export const hotelQuery = cityQuery
  .extend({ minPrice: price.optional(), maxPrice: price.optional() })
  .refine(
    ({ minPrice, maxPrice }) =>
      minPrice === undefined ||
      maxPrice === undefined ||
      comparePrices(minPrice, maxPrice) <= 0,
    { message: "minPrice must be less than or equal to maxPrice" },
  )
  .transform(({ city, minPrice, maxPrice }) => ({
    city,
    ...(minPrice === undefined ? {} : { minPrice: scoreBound(minPrice, true) }),
    ...(maxPrice === undefined
      ? {}
      : { maxPrice: scoreBound(maxPrice, false) }),
  }));

export type HotelQuery = z.infer<typeof hotelQuery>;
