import "dotenv/config";
import { z } from "zod";

export const MAX_WORKFLOW_TIMEOUT_MS = 600_000;

const positive = (fallback: number, max: number) =>
  z.coerce.number().int().min(1).max(max).default(fallback);
const delay = z.coerce.number().int().min(0).max(60_000).default(0);
const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");
const url = (protocols: string[]) =>
  z
    .string()
    .url()
    .refine((value) =>
      protocols.some((protocol) => value.startsWith(protocol)),
    );

const schema = z
  .object({
    DATABASE_URL: url(["mysql://"]),
    REDIS_URL: url(["redis://", "rediss://"]).default("redis://127.0.0.1:6379"),
    PORT: positive(3000, 65535),
    WORKER_HEALTH_PORT: positive(3001, 65535),
    TEMPORAL_ADDRESS: z
      .string()
      .regex(/^[^\s]+:\d+$/)
      .default("127.0.0.1:7233"),
    TEMPORAL_NAMESPACE: z.string().min(1).default("default"),
    TEMPORAL_TASK_QUEUE: z.string().min(1).default("hotel-aggregation"),
    SUPPLIER_BASE_URL: url(["http://", "https://"]).optional(),
    SUPPLIER_HTTP_TIMEOUT_MS: positive(2000, 60_000),
    SUPPLIER_ACTIVITY_TIMEOUT_MS: positive(3000, 120_000),
    STORAGE_ACTIVITY_TIMEOUT_MS: positive(30_000, 120_000),
    ACTIVITY_ATTEMPTS: positive(3, 10),
    CACHE_TTL_SECONDS: positive(300, 86400),
    PARTIAL_CACHE_TTL_SECONDS: positive(30, 86400),
    REQUEST_TIMEOUT_MS: positive(45_000, 600_000),
    WORKFLOW_TIMEOUT_MS: positive(60_000, MAX_WORKFLOW_TIMEOUT_MS),
    HEALTH_TIMEOUT_MS: positive(2500, 30_000),
    SUPPLIER_A_FAIL: flag,
    SUPPLIER_B_FAIL: flag,
    SUPPLIER_A_DELAY_MS: delay,
    SUPPLIER_B_DELAY_MS: delay,
    LOG_LEVEL: z
      .enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"])
      .default("info"),
  })
  .refine(
    (env) => env.SUPPLIER_HTTP_TIMEOUT_MS < env.SUPPLIER_ACTIVITY_TIMEOUT_MS,
    {
      path: ["SUPPLIER_ACTIVITY_TIMEOUT_MS"],
    },
  )
  .refine((env) => env.PARTIAL_CACHE_TTL_SECONDS < env.CACHE_TTL_SECONDS, {
    path: ["PARTIAL_CACHE_TTL_SECONDS"],
  });

export function readConfig(values: NodeJS.ProcessEnv = process.env) {
  const parsed = schema.safeParse(values);
  if (!parsed.success) {
    throw new Error(
      "Invalid configuration: " +
        parsed.error.issues.map((issue) => issue.path.join(".")).join(", "),
    );
  }
  return {
    ...parsed.data,
    supplierBaseUrl:
      parsed.data.SUPPLIER_BASE_URL ?? "http://127.0.0.1:" + parsed.data.PORT,
  };
}

export type Config = ReturnType<typeof readConfig>;
