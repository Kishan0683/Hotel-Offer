import { createServer } from "node:http";
import { once } from "node:events";
import {
  DefaultLogger,
  NativeConnection,
  Runtime,
  Worker,
} from "@temporalio/worker";
import type { Level } from "pino";
import { storage } from "../config/dependencies";
import { readConfig } from "../config/env";
import { createLogger, errorInfo } from "../config/logger";
import { HotelCache } from "../repositories/cache";
import { HotelRepository } from "../repositories/hotels";
import { createActivities } from "./activities";

async function main() {
  const config = readConfig();
  const logger = createLogger(config.LOG_LEVEL);
  Runtime.install({
    logger: new DefaultLogger("TRACE", ({ level, message, meta = {} }) => {
      const {
        sdkComponent,
        taskQueue,
        workflowId,
        workflowRunId,
        activityType,
        attempt,
        city,
        supplier,
        requestId,
        hotelCount,
        partial,
        state,
        error,
      } = meta;
      logger[level.toLowerCase() as Level](
        {
          sdkComponent,
          taskQueue,
          workflowId,
          workflowRunId,
          activityType,
          attempt,
          city,
          supplier,
          requestId,
          hotelCount,
          partial,
          state,
          error: error === undefined ? undefined : errorInfo(error),
        },
        message,
      );
    }),
  });
  const { db, redis } = storage(config, logger);
  let connection: NativeConnection | undefined;
  const readiness = createServer();
  try {
    await Promise.all([redis.connect(), db.$connect()]);
    connection = await NativeConnection.connect({
      address: config.TEMPORAL_ADDRESS,
    });
    const worker = await Worker.create({
      connection,
      namespace: config.TEMPORAL_NAMESPACE,
      taskQueue: config.TEMPORAL_TASK_QUEUE,
      workflowsPath: require.resolve("./workflows"),
      activities: createActivities(
        config,
        logger,
        new HotelRepository(db),
        new HotelCache(redis),
      ),
      shutdownGraceTime: "10 seconds",
      shutdownForceTime: "15 seconds",
    });
    readiness.on("request", (_req, res) => {
      res
        .writeHead(worker.getState() === "RUNNING" && redis.isReady ? 200 : 503)
        .end();
    });
    readiness.listen(config.WORKER_HEALTH_PORT, "127.0.0.1");
    await once(readiness, "listening");
    logger.info(
      { taskQueue: config.TEMPORAL_TASK_QUEUE },
      "Temporal worker ready to poll",
    );
    await worker.run();
  } finally {
    if (readiness.listening) readiness.close();
    await Promise.allSettled([
      db.$disconnect(),
      redis.isOpen ? redis.disconnect() : Promise.resolve(),
      connection?.close(),
    ]);
  }
}

void main().catch((error: unknown) => {
  const message =
    error instanceof Error && error.message.startsWith("Invalid configuration:")
      ? error.message
      : "Worker startup or polling failed";
  createLogger("info").fatal({ error: errorInfo(error) }, message);
  process.exitCode = 1;
});
