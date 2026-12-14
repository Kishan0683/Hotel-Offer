import { z } from "zod";
import { normalizeName } from "../services/aggregate";

const isUnicode = (value: string) => !/[\uD800-\uDFFF]/u.test(value);

const decimal = (max: number) =>
  z
    .number()
    .finite()
    .min(0)
    .max(max)
    .refine(
      (value) => Math.round(value * 100) / 100 === value,
      "Must have no more than two decimal places",
    );

export const supplierHotels = z
  .array(
    z
      .object({
        hotelId: z
          .string()
          .min(1)
          .max(100)
          .refine((value) => value === value.trim() && isUnicode(value)),
        name: z
          .string()
          .min(1)
          .max(200)
          .refine((name) => {
            const length = normalizeName(name).length;
            return length > 0 && length <= 200 && isUnicode(name);
          }),
        price: decimal(9_999_999_999.99),
        city: z.string().min(1).max(80),
        commissionPct: decimal(100),
      })
      .strict(),
  )
  .max(1000)
  .superRefine((offers, ctx) => {
    const ids = new Set<string>();
    for (const [index, offer] of offers.entries()) {
      if (ids.has(offer.hotelId)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "hotelId"],
          message: "Duplicate hotel ID",
        });
      }
      ids.add(offer.hotelId);
    }
  });
