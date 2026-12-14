import { randomUUID } from "node:crypto";
import type { ErrorRequestHandler, Request, RequestHandler } from "express";
import type { Logger } from "pino";
import { ZodError } from "zod";
import { errorInfo } from "../config/logger";
import { DeadlineError, HttpError } from "../utils/errors";

export interface RequestContext {
  requestId: string;
  log: Logger;
}

export function requestLogging(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const incoming = req.get("x-request-id");
    const requestId =
      incoming && /^[a-zA-Z0-9_-]{1,64}$/.test(incoming)
        ? incoming
        : randomUUID();
    const log = logger.child({ requestId });
    const begin = performance.now();
    res.locals.context = { requestId, log } satisfies RequestContext;
    res.set("X-Request-Id", requestId);
    res.once("finish", () => {
      log.info(
        {
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: performance.now() - begin,
        },
        "HTTP request",
      );
    });
    next();
  };
}

export function requestQuery(req: Request): Record<string, string> {
  const separator = req.originalUrl.indexOf("?");
  const values: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  if (separator === -1 || separator === req.originalUrl.length - 1)
    return values;
  const raw = req.originalUrl.slice(separator + 1);
  try {
    for (const param of raw.split("&")) {
      const separator = param.indexOf("=");
      if (separator < 1) throw new Error("Missing query assignment");
      const key = decodeURIComponent(
        param.slice(0, separator).replace(/\+/g, " "),
      );
      const value = decodeURIComponent(
        param.slice(separator + 1).replace(/\+/g, " "),
      );
      if (Object.hasOwn(values, key))
        throw new Error("Duplicate query parameter");
      values[key] = value;
    }
  } catch {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "Duplicate or malformed query parameter",
    );
  }
  return values;
}

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  _req,
  res,
  next,
) => {
  if (res.headersSent) return next(error);
  const failure =
    error instanceof HttpError
      ? error
      : error instanceof ZodError
        ? new HttpError(
            400,
            "VALIDATION_ERROR",
            error.issues[0]?.message ?? "Invalid query",
          )
        : error instanceof DeadlineError
          ? new HttpError(504, "DEADLINE_EXCEEDED", "Request deadline exceeded")
          : new HttpError(500, "INTERNAL_ERROR", "Unexpected internal error");
  const context = res.locals.context as RequestContext;
  if (failure.status >= 500) {
    context.log.warn(
      { code: failure.code, error: errorInfo(error) },
      "HTTP request failed",
    );
  }
  res
    .status(failure.status)
    .json({ error: { code: failure.code, message: failure.message } });
};
