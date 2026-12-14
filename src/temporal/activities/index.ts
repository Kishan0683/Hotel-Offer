import { Context } from "@temporalio/activity";
import type { Logger } from "pino";
import { MAX_WORKFLOW_TIMEOUT_MS, type Config } from "../../config/env";
import { errorInfo } from "../../config/logger";
import type { HotelCache } from "../../repositories/cache";
import type {
  HotelRepository,
  PersistedAggregation,
} from "../../repositories/hotels";
import { fetchHotels } from "../../suppliers/http";
import type { Aggregation, Supplier } from "../../types/hotels";

const versionOf = (startedAt: number, runId: string) =>
  String(startedAt).padStart(16, "0") + ":" + runId;

export function createActivities(
  config: Config,
  logger: Logger,
  repository: HotelRepository,
  cache: HotelCache,
) {
  const execute = async <T>(
    city: string,
    operation: (log: Logger) => Promise<T>,
    supplier?: Supplier,
  ) => {
    const { activityType, attempt, workflowExecution } = Context.current().info;
    const log = logger.child({
      activityType,
      attempt,
      workflowId: workflowExecution.workflowId,
      city,
      supplier,
    });
    const start = performance.now();
    try {
      const result = await operation(log);
      log.info({ durationMs: performance.now() - start }, "Activity completed");
      return result;
    } catch (error) {
      log.warn(
        { durationMs: performance.now() - start, error: errorInfo(error) },
        "Activity failed",
      );
      throw error;
    }
  };

  const fetch = (supplier: Supplier, city: string, requestId: string) =>
    execute(
      city,
      async (log) => {
        const result = await fetchHotels(
          config.supplierBaseUrl,
          supplier,
          city,
          config.SUPPLIER_HTTP_TIMEOUT_MS,
          Context.current().cancellationSignal,
          requestId,
        );
        log.info(
          { supplierHotelCount: result.length, requestId },
          "Supplier snapshot received",
        );
        return result;
      },
      supplier,
    );

  return {
    fetchSupplierAHotels: (city: string, requestId: string) =>
      fetch("A", city, requestId),
    fetchSupplierBHotels: (city: string, requestId: string) =>
      fetch("B", city, requestId),
    readHotelCache: (city: string, startedAt: number, runId: string) =>
      execute(city, async (log) => {
        const result = await cache.prepare(
          city,
          versionOf(startedAt, runId),
          startedAt + MAX_WORKFLOW_TIMEOUT_MS,
        );
        log.info({ cache: result ? "hit" : "miss" }, "Workflow cache lookup");
        return result;
      }),
    persistHotelResults: (run: Aggregation) =>
      execute(run.city, async (log) => {
        const persisted = await repository.save(run);
        log.info(
          { hotelCount: run.winners.length, superseded: persisted === null },
          "Aggregation persistence finished",
        );
        return persisted;
      }),
    cacheHotelResults: (
      city: string,
      startedAt: number,
      runId: string,
      results: PersistedAggregation,
    ) =>
      execute(city, async () => {
        const ttl = results.partial
          ? config.PARTIAL_CACHE_TTL_SECONDS
          : config.CACHE_TTL_SECONDS;
        await cache.put(
          city,
          results,
          results.completedAt + ttl * 1000,
          versionOf(startedAt, runId),
        );
      }),
  };
}

export type Activities = ReturnType<typeof createActivities>;
