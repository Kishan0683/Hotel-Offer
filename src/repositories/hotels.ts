import { Prisma, type PrismaClient } from "@prisma/client";
import { normalizeName } from "../services/aggregate";
import type { Aggregation, CachedHotels } from "../types/hotels";

export interface PersistedAggregation extends CachedHotels {
  completedAt: number;
}

export class HotelRepository {
  constructor(private readonly db: PrismaClient) {}

  async save(run: Aggregation): Promise<PersistedAggregation | null> {
    const { city, runId, supplierAStatus, supplierBStatus } = run;
    const startedAt = new Date(run.startedAt);
    const failed = supplierAStatus === "FAILED" && supplierBStatus === "FAILED";
    const partial =
      supplierAStatus !== "SUCCESS" || supplierBStatus !== "SUCCESS";

    return this.db.$transaction(
      async (tx) => {
        const laterRun = await tx.aggregationRun.findFirst({
          where: {
            city,
            OR: [
              { startedAt: { gt: startedAt } },
              { startedAt, id: { gt: runId } },
            ],
          },
          select: { id: true },
        });
        if (laterRun) return null;

        const existing = await tx.aggregationRun.findUnique({
          where: { id: runId },
        });
        const ledger =
          existing ??
          (await tx.aggregationRun.create({
            data: {
              id: runId,
              workflowId: run.workflowId,
              city,
              status: failed ? "FAILED" : partial ? "PARTIAL" : "SUCCESS",
              supplierAStatus,
              supplierBStatus,
              hotelCount: run.winners.length,
              startedAt,
              errorMessage: failed
                ? "Both suppliers failed"
                : partial
                  ? "One supplier failed"
                  : null,
            },
          }));

        const hotels: CachedHotels["hotels"] = [];
        if (failed)
          return { completedAt: ledger.completedAt.getTime(), partial, hotels };

        if (!existing) {
          const authoritative = [
            ...(supplierAStatus === "SUCCESS" ? ["A" as const] : []),
            ...(supplierBStatus === "SUCCESS" ? ["B" as const] : []),
          ];
          await tx.supplierOffer.updateMany({
            where: {
              supplier: { in: authoritative },
              isAvailable: true,
              hotel: { city },
            },
            data: { isAvailable: false },
          });

          const winningNames = new Map(
            run.winners.map((offer) => [offer.normalizedName, offer.name]),
          );
          const hotelIds = new Map<string, number>();
          const offerIds = new Map<string, number>();
          for (const offer of run.offers) {
            const normalizedName = normalizeName(offer.name);
            let hotelId = hotelIds.get(normalizedName);
            if (hotelId === undefined) {
              const name = winningNames.get(normalizedName) ?? offer.name;
              const hotel = await tx.hotel.upsert({
                where: { city_normalizedName: { city, normalizedName } },
                create: { city, normalizedName, name },
                update: { name },
                select: { id: true },
              });
              hotelId = hotel.id;
              hotelIds.set(normalizedName, hotelId);
            }
            const identity = {
              hotelId,
              supplier: offer.supplier,
              supplierHotelId: offer.hotelId,
            };
            const snapshot = {
              price: new Prisma.Decimal(offer.price),
              commissionPct: new Prisma.Decimal(offer.commissionPct),
              lastFetchedAt: startedAt,
              isAvailable: true,
            };
            const saved = await tx.supplierOffer.upsert({
              where: { hotelId_supplier_supplierHotelId: identity },
              create: { ...identity, ...snapshot },
              update: snapshot,
              select: { id: true },
            });
            offerIds.set(
              JSON.stringify([offer.supplier, offer.hotelId]),
              saved.id,
            );
          }

          await tx.bestHotelOffer.deleteMany({
            where: {
              hotel: { city },
              hotelId: { notIn: [...hotelIds.values()] },
            },
          });
          for (const winner of run.winners) {
            const hotelId = hotelIds.get(winner.normalizedName);
            const supplierOfferId = offerIds.get(
              JSON.stringify([winner.supplier, winner.hotelId]),
            );
            if (hotelId === undefined || supplierOfferId === undefined) {
              throw new Error("Winning offer is absent from the snapshot");
            }
            const data = {
              supplierOfferId,
              price: new Prisma.Decimal(winner.price),
              commissionPct: new Prisma.Decimal(winner.commissionPct),
              aggregatedAt: startedAt,
            };
            await tx.bestHotelOffer.upsert({
              where: { hotelId },
              create: { hotelId, ...data },
              update: data,
            });
          }
          await tx.aggregationRun.update({
            where: { id: runId },
            data: { completedAt: new Date() },
          });
        }

        const current = await tx.bestHotelOffer.findMany({
          where: { hotel: { city } },
          include: {
            hotel: true,
            supplierOffer: { select: { supplier: true } },
          },
        });
        const byName = new Map(
          current.map((row) => [row.hotel.normalizedName, row]),
        );
        for (const winner of run.winners) {
          const row = byName.get(winner.normalizedName);
          if (!row)
            throw new Error(
              "Persisted winner is absent from the current snapshot",
            );
          hotels.push({
            name: row.hotel.name,
            price: row.price.toNumber(),
            commissionPct: row.commissionPct.toNumber(),
            supplier:
              row.supplierOffer.supplier === "A" ? "Supplier A" : "Supplier B",
          });
        }
        const completed =
          existing ??
          (await tx.aggregationRun.findUniqueOrThrow({ where: { id: runId } }));
        return {
          completedAt: completed.completedAt.getTime(),
          partial,
          hotels,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 3000,
        timeout: 25_000,
      },
    );
  }
}
