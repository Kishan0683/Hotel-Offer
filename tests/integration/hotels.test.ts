import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient } from "@prisma/client";
import { Client, Connection } from "@temporalio/client";
import {
  DefaultLogger,
  NativeConnection,
  Runtime,
  Worker,
} from "@temporalio/worker";
import { createClient } from "redis";
import request from "supertest";
import { createApp } from "../../src/app";
import { readConfig } from "../../src/config/env";
import { createLogger } from "../../src/config/logger";
import { HotelCache } from "../../src/repositories/cache";
import { HotelRepository } from "../../src/repositories/hotels";
import { bestOffers } from "../../src/services/aggregate";
import { HotelService } from "../../src/services/hotels";
import { fetchHotels } from "../../src/suppliers/http";
import { createActivities } from "../../src/temporal/activities";
import { aggregateCity } from "../../src/temporal/client";
import type { Aggregation, Hotel, Offer } from "../../src/types/hotels";

jest.setTimeout(60_000);

const taskQueue = "hotel-integration-" + randomUUID();
const cityPrefix =
  "test" +
  randomUUID()
    .replace(/[^a-f]/g, "")
    .slice(0, 12);
const cacheKeys = (city: string) =>
  ["prices", "details", "metadata"].map(
    (key) => "hotels:{" + city + "}:" + key,
  );
const label = (city: string) => "aggregate-hotels:" + city;
const cities = [
  "delhi",
  "mumbai",
  cityPrefix,
  cityPrefix + "cache",
  cityPrefix + "persist",
];
const config = readConfig({
  ...process.env,
  TEMPORAL_TASK_QUEUE: taskQueue,
  ACTIVITY_ATTEMPTS: "2",
  CACHE_TTL_SECONDS: "60",
  PARTIAL_CACHE_TTL_SECONDS: "10",
  LOG_LEVEL: "silent",
});

let db: PrismaClient;
let redis: ReturnType<typeof createClient>;
let connection: Connection;
let nativeConnection: NativeConnection;
let worker: Worker;
let running: Promise<void>;
let server: Server;
let cache: HotelCache;
let repo: HotelRepository;

async function clearFixtures() {
  await redis.del(
    cities.flatMap((city) => [
      ...cacheKeys(city),
      "hotels:{" + city + "}:version",
    ]),
  );
  await db.$transaction([
    db.bestHotelOffer.deleteMany({
      where: { hotel: { city: { in: cities } } },
    }),
    db.supplierOffer.deleteMany({ where: { hotel: { city: { in: cities } } } }),
    db.hotel.deleteMany({ where: { city: { in: cities } } }),
    db.aggregationRun.deleteMany({ where: { city: { in: cities } } }),
  ]);
}

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  if (
    !new URL(config.DATABASE_URL).pathname.endsWith("_test") ||
    !/^[1-9]\d*$/.test(new URL(config.REDIS_URL).pathname.slice(1))
  ) {
    throw new Error(
      "Integration tests require a dedicated _test database and a nonzero Redis database index",
    );
  }
  db = new PrismaClient({ datasourceUrl: config.DATABASE_URL });
  redis = createClient({
    url: config.REDIS_URL,
    socket: { reconnectStrategy: false },
  });
  redis.on("error", () => undefined);
  await Promise.all([db.$connect(), redis.connect()]);
  await clearFixtures();
  cache = new HotelCache(redis);
  repo = new HotelRepository(db);
  connection = await Connection.connect({
    address: config.TEMPORAL_ADDRESS,
    connectTimeout: 5000,
  });
  nativeConnection = await NativeConnection.connect({
    address: config.TEMPORAL_ADDRESS,
  });
  const client = new Client({
    connection,
    namespace: config.TEMPORAL_NAMESPACE,
  });
  const logger = createLogger("silent");
  const service = new HotelService(cache, (city, requestId) =>
    aggregateCity(client, config, city, requestId),
  );
  server = createApp(config, logger, service, {
    mysql: () => db.$queryRaw`SELECT 1`,
    redis: () => redis.ping(),
    temporal: () =>
      connection.workflowService.describeNamespace({
        namespace: config.TEMPORAL_NAMESPACE,
      }),
    supplierA: () => fetchHotels(config.supplierBaseUrl, "A", "delhi", 2000),
    supplierB: () => fetchHotels(config.supplierBaseUrl, "B", "delhi", 2000),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  config.supplierBaseUrl =
    "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  worker = await Worker.create({
    connection: nativeConnection,
    namespace: config.TEMPORAL_NAMESPACE,
    taskQueue,
    workflowsPath: require.resolve("../../src/temporal/workflows"),
    activities: createActivities(config, logger, repo, cache),
  });
  running = worker.run();
});

afterAll(async () => {
  if (worker?.getState() === "RUNNING") worker.shutdown();
  try {
    await running;
  } finally {
    try {
      if (redis?.isReady && db) await clearFixtures();
    } finally {
      if (server?.listening)
        await new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.allSettled([
        redis?.isOpen ? redis.disconnect() : undefined,
        db?.$disconnect(),
        connection?.close(),
        nativeConnection?.close(),
      ]);
    }
  }
});

const expected: Hotel[] = [
  { name: "Holtin", price: 5340, commissionPct: 20, supplier: "Supplier B" },
  { name: "Radison", price: 5900, commissionPct: 13, supplier: "Supplier A" },
  { name: "Marriott", price: 7200, commissionPct: 12, supplier: "Supplier B" },
  { name: "Taj", price: 8500, commissionPct: 15, supplier: "Supplier A" },
];

it("coalesces concurrent Delhi cache misses and persists the offers and winners", async () => {
  const responses = await Promise.all(
    Array.from({ length: 6 }, () =>
      request(server).get("/api/hotels?city=%20DELHI%20").expect(200),
    ),
  );
  for (const result of responses) expect(result.body).toEqual(expected);
  expect(
    await db.aggregationRun.count({ where: { workflowId: label("delhi") } }),
  ).toBe(1);
  expect(
    await db.supplierOffer.count({ where: { hotel: { city: "delhi" } } }),
  ).toBe(6);
  const stored = await db.bestHotelOffer.findMany({
    where: { hotel: { city: "delhi" } },
    orderBy: { price: "asc" },
    include: { hotel: true, supplierOffer: true },
  });
  expect(
    stored.map((row) => [
      row.hotel.name,
      row.price.toNumber(),
      row.supplierOffer.supplier,
    ]),
  ).toEqual(
    expected.map((hotel) => [
      hotel.name,
      hotel.price,
      hotel.supplier.slice(-1),
    ]),
  );
  expect(await redis.zRangeWithScores("hotels:{delhi}:prices", 0, -1)).toEqual(
    expected.map((hotel) => expect.objectContaining({ score: hotel.price })),
  );
  await request(server).get("/api/hotels?city=delhi").expect(200, expected);
  expect(
    await db.aggregationRun.count({ where: { workflowId: label("delhi") } }),
  ).toBe(1);
});

it.each([
  ["minPrice=7000", [7200, 8500]],
  ["maxPrice=5900", [5340, 5900]],
  ["minPrice=5000&maxPrice=6000", [5340, 5900]],
  ["minPrice=5340&maxPrice=5340", [5340]],
  ["maxPrice=5000", []],
  ["minPrice=5340.0000000000001&maxPrice=5900", [5900]],
  ["maxPrice=5900.009999999999999", [5340, 5900]],
])(
  "executes inclusive price filtering in Redis for %s",
  async (query, prices) => {
    const calls = () =>
      redis
        .info("commandstats")
        .then((stats) =>
          Number(
            /(?:^|\n)cmdstat_zrangebyscore:calls=(\d+)/.exec(stats)?.[1] ?? 0,
          ),
        );
    const before = await calls();
    const response = await request(server)
      .get("/api/hotels?city=delhi&" + query)
      .expect(200);
    expect((response.body as Hotel[]).map((hotel) => hotel.price)).toEqual(
      prices,
    );
    expect(await calls()).toBeGreaterThan(before);
  },
);

it("aggregates and caches a city before applying a cold price query", async () => {
  expect(await cache.get({ city: "mumbai" })).toBeNull();
  const response = await request(server)
    .get("/api/hotels?city=mumbai&minPrice=6100&maxPrice=6100")
    .expect(200);
  expect(response.body).toEqual([
    {
      name: "Harbour View",
      price: 6100,
      commissionPct: 16,
      supplier: "Supplier B",
    },
  ]);
  expect(await redis.zCard("hotels:{mumbai}:prices")).toBe(3);
});

it("rejects invalid, duplicate and malformed query parameters", async () => {
  for (const path of [
    "/api/hotels",
    "/api/hotels?city=delhi&minPrice=10&maxPrice=9",
    "/api/hotels?city=delhi&minPrice=5340.0000000000001&maxPrice=5340",
    "/api/hotels?city=delhi&city=mumbai",
    "/api/hotels?city=delhi&maxPrice=%ZZ",
  ]) {
    const response = await request(server).get(path).expect(400);
    expect(response.body).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
  }
  await request(server).get("/unknown").expect(404);
});

it("caches an empty city and allows a fresh run after expiration", async () => {
  const path = "/api/hotels?city=" + cityPrefix;
  await request(server).get(path).expect(200, []);
  await request(server)
    .get(path + "&minPrice=5")
    .expect(200, []);
  expect(await db.aggregationRun.count({ where: { city: cityPrefix } })).toBe(
    1,
  );
  await redis.pExpire("hotels:{" + cityPrefix + "}:metadata", 30);
  await delay(100);
  await request(server).get(path).expect(200, []);
  expect(await db.aggregationRun.count({ where: { city: cityPrefix } })).toBe(
    2,
  );
});

it("atomically replaces stale entries and leaves the first TTL on retry", async () => {
  const city = cityPrefix + "cache";
  const validUntil = Date.now() + 20_000;
  await cache.prepare(city, "01", validUntil);
  await cache.put(city, { partial: false, hotels: expected }, validUntil, "01");
  await redis.del("hotels:{" + city + "}:metadata");
  await cache.prepare(city, "02", validUntil + 50_000);
  await cache.put(
    city,
    { partial: true, hotels: expected.slice(0, 1) },
    validUntil,
    "02",
  );
  const ttl = await redis.pTTL("hotels:{" + city + "}:metadata");
  await cache.put(
    city,
    { partial: false, hotels: expected },
    validUntil + 50_000,
    "02",
  );
  expect(
    await redis.pTTL("hotels:{" + city + "}:metadata"),
  ).toBeLessThanOrEqual(ttl);
  expect(await cache.get({ city })).toEqual({
    partial: true,
    hotels: expected.slice(0, 1),
  });
  expect(await redis.hLen("hotels:{" + city + "}:details")).toBe(1);
  expect(await redis.zCard("hotels:{" + city + "}:prices")).toBe(1);
  await redis.del(cacheKeys(city));
  await cache.put(city, { partial: false, hotels: expected }, validUntil, "01");
  expect(await cache.get({ city })).toBeNull();
});

it("rejects late publication after a newer run starts, even when the newer run never publishes", async () => {
  const city = cityPrefix + "cache";
  const deadline = Date.now() + 15_000;
  expect(await cache.prepare(city, "03", deadline)).toBeNull();
  expect(await cache.prepare(city, "04", deadline)).toBeNull();
  await cache.prepare(city, "03", deadline);
  await cache.put(city, { partial: false, hotels: expected }, deadline, "03");
  expect(await cache.get({ city })).toBeNull();
  await redis.del("hotels:{" + city + "}:version");
  await cache.put(city, { partial: false, hotels: expected }, deadline, "03");
  expect(await cache.get({ city })).toBeNull();
});

it("MySQL rejects an offer linked as the winner for a different hotel", async () => {
  const holtin = await db.hotel.findUniqueOrThrow({
    where: { city_normalizedName: { city: "delhi", normalizedName: "holtin" } },
  });
  const losingRadison = await db.supplierOffer.findFirstOrThrow({
    where: { hotel: { city: "delhi" }, supplier: "B", supplierHotelId: "b2" },
  });
  await expect(
    db.bestHotelOffer.update({
      where: { hotelId: holtin.id },
      data: { supplierOfferId: losingRadison.id },
    }),
  ).rejects.toMatchObject({ code: "P2003" });
});

it("persists retried writes once and reconciles only successful supplier snapshots", async () => {
  const city = cityPrefix + "persist";
  const now = Date.now() - 100;
  const offers: Offer[] = [
    {
      city,
      supplier: "A",
      hotelId: "a1",
      name: "One",
      price: 10,
      commissionPct: 5,
    },
    {
      city,
      supplier: "B",
      hotelId: "b1",
      name: "Two",
      price: 11,
      commissionPct: 6,
    },
  ];
  const full: Aggregation = {
    city,
    runId: randomUUID(),
    workflowId: label(city),
    startedAt: now,
    supplierAStatus: "SUCCESS",
    supplierBStatus: "SUCCESS",
    offers,
    winners: bestOffers(offers),
  };
  expect(await repo.save(full)).toEqual(await repo.save(full));
  expect(await db.aggregationRun.count({ where: { city } })).toBe(1);
  expect(await db.supplierOffer.count({ where: { hotel: { city } } })).toBe(2);
  const partial: Aggregation = {
    ...full,
    runId: randomUUID(),
    startedAt: now + 10,
    supplierBStatus: "FAILED",
    offers: [],
    winners: [],
  };
  expect(await repo.save(partial)).toMatchObject({ partial: true, hotels: [] });
  const snapshots = await db.supplierOffer.findMany({
    where: { hotel: { city } },
    orderBy: { supplier: "asc" },
  });
  expect(snapshots.map((offer) => [offer.supplier, offer.isAvailable])).toEqual(
    [
      ["A", false],
      ["B", true],
    ],
  );
  expect(await db.bestHotelOffer.count({ where: { hotel: { city } } })).toBe(0);
  expect(await repo.save(full)).toBeNull();
});

it("serves partial snapshots and reports both suppliers unavailable without caching a failure", async () => {
  const original = config.supplierBaseUrl;
  const logger = createLogger("silent");
  const unusedService = new HotelService(cache, async () => undefined);
  const checks = {
    mysql: async () => undefined,
    redis: async () => undefined,
    temporal: async () => undefined,
    supplierA: async () => undefined,
    supplierB: async () => undefined,
  };
  for (const [failA, failB] of [
    [true, false],
    [false, true],
    [true, true],
  ] as const) {
    await redis.del(cacheKeys("mumbai"));
    const faulty = createApp(
      { ...config, SUPPLIER_A_FAIL: failA, SUPPLIER_B_FAIL: failB },
      logger,
      unusedService,
      checks,
    ).listen(0, "127.0.0.1");
    await once(faulty, "listening");
    config.supplierBaseUrl =
      "http://127.0.0.1:" + (faulty.address() as AddressInfo).port;
    try {
      if (failA && failB) {
        const failed = await request(server)
          .get("/api/hotels?city=mumbai")
          .expect(503);
        expect(failed.body).toMatchObject({
          error: { code: "SUPPLIERS_UNAVAILABLE" },
        });
        expect(await cache.get({ city: "mumbai" })).toBeNull();
        expect(
          (await request(server).get("/health").expect(503)).body.status,
        ).toBe("unhealthy");
      } else {
        const partial = await request(server)
          .get("/api/hotels?city=mumbai")
          .expect(200)
          .expect("X-Partial-Results", "true");
        expect(
          (partial.body as Hotel[]).map((hotel) => hotel.supplier),
        ).toEqual(Array<string>(2).fill(failA ? "Supplier B" : "Supplier A"));
        expect(await redis.ttl("hotels:{mumbai}:metadata")).toBeGreaterThan(0);
        expect(await redis.ttl("hotels:{mumbai}:metadata")).toBeLessThanOrEqual(
          config.PARTIAL_CACHE_TTL_SECONDS,
        );
        expect(
          (await request(server).get("/health").expect(200)).body.status,
        ).toBe("degraded");
      }
    } finally {
      config.supplierBaseUrl = original;
      await new Promise<void>((resolve) => faulty.close(() => resolve()));
    }
  }
});

it("maps a Temporal execution timeout to a deadline response", async () => {
  const client = new Client({
    connection,
    namespace: config.TEMPORAL_NAMESPACE,
  });
  await expect(
    aggregateCity(
      client,
      {
        ...config,
        TEMPORAL_TASK_QUEUE: randomUUID(),
        WORKFLOW_TIMEOUT_MS: 400,
      },
      cityPrefix,
      "deadline-test",
    ),
  ).rejects.toMatchObject({ status: 504, code: "DEADLINE_EXCEEDED" });
});

it("checks real infrastructure and both HTTP supplier routes", async () => {
  const response = await request(server).get("/health").expect(200);
  expect(response.body).toEqual({
    status: "healthy",
    services: {
      api: "up",
      mysql: "up",
      redis: "up",
      temporal: "up",
      supplierA: "up",
      supplierB: "up",
    },
  });
  await request(server).get("/supplierA/hotels?city=mumbai").expect(200);
  await request(server)
    .get("/supplierB/hotels?city=" + cityPrefix)
    .expect(200, []);
});
