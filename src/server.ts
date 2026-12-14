import { createServer } from "node:http";
import { once } from "node:events";
import { Client } from "@temporalio/client";
import { createApp } from "./app";
import { storage, temporalConnection } from "./config/dependencies";
import { readConfig } from "./config/env";
import { createLogger, errorInfo } from "./config/logger";
import { HotelCache } from "./repositories/cache";
import { HotelService } from "./services/hotels";
import { fetchHotels } from "./suppliers/http";
import { aggregateCity } from "./temporal/client";

async function main() {
  const config = readConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const { db, redis } = storage(config, logger);
  const connection = temporalConnection(config);
  const client = new Client({
    connection,
    namespace: config.TEMPORAL_NAMESPACE,
  });
  const hotels = new HotelService(new HotelCache(redis), (city, requestId) =>
    aggregateCity(client, config, city, requestId),
  );
  const checks = {
    mysql: () => db.$queryRaw`SELECT 1`,
    redis: () => redis.ping(),
    temporal: () =>
      connection.withDeadline(Date.now() + config.HEALTH_TIMEOUT_MS, () =>
        connection.workflowService.describeNamespace({
          namespace: config.TEMPORAL_NAMESPACE,
        }),
      ),
    supplierA: () =>
      fetchHotels(
        config.supplierBaseUrl,
        "A",
        "delhi",
        config.HEALTH_TIMEOUT_MS,
      ),
    supplierB: () =>
      fetchHotels(
        config.supplierBaseUrl,
        "B",
        "delhi",
        config.HEALTH_TIMEOUT_MS,
      ),
  };
  const server = createServer(
    {
      maxHeaderSize: 8192,
      headersTimeout: 10_000,
      requestTimeout: 15_000,
    },
    createApp(config, logger, hotels, checks),
  );

  const cleanup = () =>
    Promise.allSettled([
      db.$disconnect(),
      redis.isOpen ? redis.disconnect() : Promise.resolve(),
      connection.close(),
    ]);
  try {
    void redis
      .connect()
      .catch((error: unknown) =>
        logger.warn({ error: errorInfo(error) }, "Redis unavailable"),
      );
    server.listen(config.PORT, "0.0.0.0");
    await once(server, "listening");
  } catch (error) {
    await cleanup();
    throw error;
  }
  logger.info({ port: config.PORT }, "API listening");

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const force = setTimeout(() => server.closeAllConnections(), 10_000);
    force.unref();
    server.close(() => {
      clearTimeout(force);
      void cleanup();
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

void main().catch((error: unknown) => {
  const message =
    error instanceof Error && error.message.startsWith("Invalid configuration:")
      ? error.message
      : "API startup failed";
  createLogger("info").fatal({ error: errorInfo(error) }, message);
  process.exitCode = 1;
});
