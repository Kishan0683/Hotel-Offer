import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import type { Config } from "./config/env";
import {
  errorHandler,
  requestLogging,
  requestQuery,
  type RequestContext,
} from "./middlewares/http";
import { getHealth, type HealthChecks } from "./services/health";
import type { HotelService } from "./services/hotels";
import { mockHotels } from "./suppliers/mock";
import { HttpError, withDeadline } from "./utils/errors";
import { cityQuery, hotelQuery } from "./validators/query";

export function createApp(
  config: Config,
  logger: Logger,
  hotels: HotelService,
  checks: HealthChecks,
) {
  const app = express();
  app.disable("x-powered-by");
  app.set("query parser", false);
  app.use(helmet());
  app.use(requestLogging(logger));
  app.use((req, _res, next) => {
    if (req.originalUrl.length > 2048)
      return next(
        new HttpError(400, "VALIDATION_ERROR", "Request URL is too long"),
      );
    next();
  });

  app.get("/api/hotels", async (req, res) => {
    const query = hotelQuery.parse(requestQuery(req));
    const { requestId, log } = res.locals.context as RequestContext;
    const result = await withDeadline(
      hotels.list(query, requestId, log),
      config.REQUEST_TIMEOUT_MS,
    );
    if (result.partial) res.set("X-Partial-Results", "true");
    res.set("Cache-Control", "no-store").json(result.hotels);
  });

  for (const supplier of ["A", "B"] as const) {
    const failed =
      supplier === "A" ? config.SUPPLIER_A_FAIL : config.SUPPLIER_B_FAIL;
    const delayMs =
      supplier === "A"
        ? config.SUPPLIER_A_DELAY_MS
        : config.SUPPLIER_B_DELAY_MS;
    app.get("/supplier" + supplier + "/hotels", async (req, res) => {
      const { city } = cityQuery.parse(requestQuery(req));
      if (delayMs > 0) {
        const controller = new AbortController();
        const abort = () => controller.abort();
        res.once("close", abort);
        try {
          await delay(delayMs, undefined, { signal: controller.signal });
        } catch (error) {
          if (controller.signal.aborted) return;
          throw error;
        } finally {
          res.off("close", abort);
        }
      }
      if (failed)
        throw new HttpError(
          503,
          "SUPPLIER_UNAVAILABLE",
          "Supplier " + supplier + " is unavailable",
        );
      res.json(mockHotels(supplier, city));
    });
  }

  app.get("/health", async (_req, res) => {
    const result = await getHealth(checks, config.HEALTH_TIMEOUT_MS);
    res
      .set("Cache-Control", "no-store")
      .status(result.statusCode)
      .json(result.body);
  });

  app.use((_req, _res, next) =>
    next(new HttpError(404, "NOT_FOUND", "Endpoint not found")),
  );
  app.use(errorHandler);
  return app;
}
