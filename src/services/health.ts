import { withDeadline } from "../utils/errors";

export type HealthChecks = Record<
  "mysql" | "redis" | "temporal" | "supplierA" | "supplierB",
  () => Promise<unknown>
>;

export async function getHealth(checks: HealthChecks, timeoutMs: number) {
  const [mysql, redis, temporal, supplierA, supplierB] = await Promise.all(
    [
      checks.mysql,
      checks.redis,
      checks.temporal,
      checks.supplierA,
      checks.supplierB,
    ].map(async (check) =>
      withDeadline(Promise.resolve().then(check), timeoutMs).then(
        () => "up" as const,
        () => "down" as const,
      ),
    ),
  );
  const unavailable =
    mysql === "down" ||
    redis === "down" ||
    temporal === "down" ||
    (supplierA === "down" && supplierB === "down");
  return {
    statusCode: unavailable ? 503 : 200,
    body: {
      status: unavailable
        ? "unhealthy"
        : supplierA === "down" || supplierB === "down"
          ? "degraded"
          : "healthy",
      services: { api: "up", mysql, redis, temporal, supplierA, supplierB },
    },
  };
}
