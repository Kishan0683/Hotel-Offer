import { PrismaClient } from "@prisma/client";
import { Connection } from "@temporalio/client";
import type { Logger } from "pino";
import { createClient } from "redis";
import type { Config } from "./env";
import { errorInfo } from "./logger";

export function storage(config: Config, logger: Logger) {
  const db = new PrismaClient({ datasourceUrl: config.DATABASE_URL });
  const redis = createClient({
    url: config.REDIS_URL,
    disableOfflineQueue: true,
    socket: { connectTimeout: config.HEALTH_TIMEOUT_MS },
  });
  redis.on("error", (error: unknown) =>
    logger.warn({ error: errorInfo(error) }, "Redis connection error"),
  );
  return { db, redis };
}

export function temporalConnection(config: Config) {
  return Connection.lazy({
    address: config.TEMPORAL_ADDRESS,
    connectTimeout: config.HEALTH_TIMEOUT_MS,
  });
}
