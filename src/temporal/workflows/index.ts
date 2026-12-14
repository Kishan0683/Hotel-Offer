import {
  ApplicationFailure,
  log,
  proxyActivities,
  workflowInfo,
} from "@temporalio/workflow";
import { bestOffers } from "../../services/aggregate";
import type {
  Aggregation,
  CachedHotels,
  Offer,
  WorkflowInput,
} from "../../types/hotels";
import { cityValue } from "../../validators/query";
import type { Activities } from "../activities";

export async function aggregateHotelsWorkflow(
  input: WorkflowInput,
  requestId: string,
): Promise<CachedHotels> {
  const city = cityValue.safeParse(input.city);
  if (!city.success || city.data !== input.city) {
    throw ApplicationFailure.nonRetryable(
      "Expected a normalized city",
      "INVALID_CITY",
    );
  }
  const { workflowId, runId, startTime } = workflowInfo();
  const retry = {
    maximumAttempts: input.activityAttempts,
    initialInterval: 250,
    maximumInterval: 2000,
  };
  const supplier = proxyActivities<
    Pick<Activities, "fetchSupplierAHotels" | "fetchSupplierBHotels">
  >({
    startToCloseTimeout: input.supplierActivityTimeoutMs,
    retry,
  });
  const storage = proxyActivities<
    Omit<Activities, "fetchSupplierAHotels" | "fetchSupplierBHotels">
  >({
    startToCloseTimeout: input.storageActivityTimeoutMs,
    retry,
  });

  // Reuse an intervening cache fill or reserve publication for this run.
  const cached = await storage.readHotelCache(
    city.data,
    startTime.getTime(),
    runId,
  );
  if (cached) return cached;

  const [a, b] = await Promise.allSettled([
    supplier.fetchSupplierAHotels(city.data, requestId),
    supplier.fetchSupplierBHotels(city.data, requestId),
  ]);
  if (a.status === "rejected")
    log.warn("Supplier activity failed", {
      city: city.data,
      requestId,
      supplier: "A",
    });
  if (b.status === "rejected")
    log.warn("Supplier activity failed", {
      city: city.data,
      requestId,
      supplier: "B",
    });
  const offers: Offer[] = [
    ...(a.status === "fulfilled"
      ? a.value.map((offer): Offer => ({ ...offer, supplier: "A" }))
      : []),
    ...(b.status === "fulfilled"
      ? b.value.map((offer): Offer => ({ ...offer, supplier: "B" }))
      : []),
  ];
  const run: Aggregation = {
    city: city.data,
    workflowId,
    runId,
    startedAt: startTime.getTime(),
    supplierAStatus: a.status === "fulfilled" ? "SUCCESS" : "FAILED",
    supplierBStatus: b.status === "fulfilled" ? "SUCCESS" : "FAILED",
    offers,
    winners: bestOffers(offers),
  };
  const bothFailed = a.status === "rejected" && b.status === "rejected";
  let persisted;
  try {
    persisted = await storage.persistHotelResults(run);
  } catch (error) {
    if (bothFailed) {
      log.error("Failed to record the unavailable supplier snapshot", {
        city: city.data,
        requestId,
      });
    } else {
      throw error;
    }
  }
  if (bothFailed) {
    throw ApplicationFailure.nonRetryable(
      "Both suppliers are unavailable",
      "SUPPLIERS_UNAVAILABLE",
    );
  }
  if (!persisted)
    throw ApplicationFailure.nonRetryable(
      "Aggregation was superseded",
      "SUPERSEDED",
    );
  await storage.cacheHotelResults(city.data, run.startedAt, runId, persisted);
  log.info("Hotel aggregation completed", {
    city: city.data,
    requestId,
    hotelCount: run.winners.length,
    partial: persisted.partial,
  });
  return { hotels: persisted.hotels, partial: persisted.partial };
}
