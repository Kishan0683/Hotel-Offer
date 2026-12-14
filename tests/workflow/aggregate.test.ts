import { randomUUID } from "node:crypto";
import { ApplicationFailure } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
  bundleWorkflowCode,
  DefaultLogger,
  Runtime,
  Worker,
  type WorkflowBundle,
} from "@temporalio/worker";
import type { Activities } from "../../src/temporal/activities";
import { aggregateHotelsWorkflow } from "../../src/temporal/workflows";
import type { SupplierHotel } from "../../src/types/hotels";

jest.setTimeout(60_000);

let environment: TestWorkflowEnvironment;
let workflowBundle: WorkflowBundle;
const hotel: SupplierHotel = {
  hotelId: "id",
  name: "Holtin",
  city: "delhi",
  price: 6000,
  commissionPct: 10,
};

beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
  workflowBundle = await bundleWorkflowCode({
    workflowsPath: require.resolve("../../src/temporal/workflows"),
  });
  const address = process.env.TEMPORAL_TEST_ADDRESS;
  const path = process.env.TEMPORAL_TEST_EXECUTABLE;
  environment = address
    ? await TestWorkflowEnvironment.createFromExistingServer({ address })
    : await TestWorkflowEnvironment.createLocal({
        server: path
          ? { executable: { type: "existing-path", path } }
          : undefined,
      });
});

afterAll(async () => {
  await environment?.teardown();
});

function fixtures(overrides: Partial<Activities> = {}) {
  return {
    readHotelCache: jest
      .fn<
        ReturnType<Activities["readHotelCache"]>,
        Parameters<Activities["readHotelCache"]>
      >()
      .mockResolvedValue(null),
    fetchSupplierAHotels: jest
      .fn<
        ReturnType<Activities["fetchSupplierAHotels"]>,
        Parameters<Activities["fetchSupplierAHotels"]>
      >()
      .mockResolvedValue([hotel]),
    fetchSupplierBHotels: jest
      .fn<
        ReturnType<Activities["fetchSupplierBHotels"]>,
        Parameters<Activities["fetchSupplierBHotels"]>
      >()
      .mockResolvedValue([{ ...hotel, price: 5340 }]),
    persistHotelResults: jest
      .fn<
        ReturnType<Activities["persistHotelResults"]>,
        Parameters<Activities["persistHotelResults"]>
      >()
      .mockImplementation(async (run) => ({
        partial:
          run.supplierAStatus === "FAILED" || run.supplierBStatus === "FAILED",
        completedAt: Date.now(),
        hotels: run.winners.map(({ name, price, commissionPct, supplier }) => ({
          name,
          price,
          commissionPct,
          supplier: supplier === "A" ? "Supplier A" : "Supplier B",
        })),
      })),
    cacheHotelResults: jest
      .fn<
        ReturnType<Activities["cacheHotelResults"]>,
        Parameters<Activities["cacheHotelResults"]>
      >()
      .mockResolvedValue(undefined),
    ...overrides,
  };
}

async function execute(activities: Activities = fixtures()) {
  const taskQueue = randomUUID();
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowBundle,
    activities,
  });
  return worker.runUntil(
    environment.client.workflow.execute(aggregateHotelsWorkflow, {
      taskQueue,
      workflowId: randomUUID(),
      workflowExecutionTimeout: "15 seconds",
      args: [
        {
          city: "delhi",
          supplierActivityTimeoutMs: 4000,
          storageActivityTimeoutMs: 4000,
          activityAttempts: 2,
        },
        "test",
      ],
    }),
  );
}

const permanent = () =>
  ApplicationFailure.nonRetryable(
    "Simulated failure",
    "INVALID_SUPPLIER_PAYLOAD",
  );

it("runs both supplier activities concurrently and persists and caches the winner", async () => {
  let arrivals = 0;
  let release: () => void = () => undefined;
  const bothArrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waitForBoth = async (price: number) => {
    if (++arrivals === 2) release();
    await bothArrived;
    return [{ ...hotel, price }];
  };
  const activities = fixtures({
    fetchSupplierAHotels: () => waitForBoth(6000),
    fetchSupplierBHotels: () => waitForBoth(5340),
  });
  await expect(execute(activities)).resolves.toMatchObject({
    partial: false,
    hotels: [{ price: 5340, supplier: "Supplier B" }],
  });
  expect(activities.persistHotelResults).toHaveBeenCalledTimes(1);
  expect(activities.cacheHotelResults).toHaveBeenCalledWith(
    "delhi",
    expect.any(Number),
    expect.any(String),
    expect.objectContaining({
      partial: false,
      hotels: [expect.objectContaining({ price: 5340 })],
    }),
  );
});

it.each(["A", "B"] as const)(
  "returns the other supplier when supplier %s fails permanently",
  async (supplier) => {
    const fail = jest.fn().mockRejectedValue(permanent());
    const activities = fixtures(
      supplier === "A"
        ? { fetchSupplierAHotels: fail }
        : { fetchSupplierBHotels: fail },
    );
    await expect(execute(activities)).resolves.toMatchObject({
      partial: true,
      hotels: [{ supplier: supplier === "A" ? "Supplier B" : "Supplier A" }],
    });
    expect(fail).toHaveBeenCalledTimes(1);
    expect(activities.cacheHotelResults).toHaveBeenCalledTimes(1);
  },
);

it("records failure without caching when neither supplier succeeds", async () => {
  const fail = jest.fn().mockRejectedValue(permanent());
  const activities = fixtures({
    fetchSupplierAHotels: fail,
    fetchSupplierBHotels: fail,
  });
  await expect(execute(activities)).rejects.toMatchObject({
    cause: { type: "SUPPLIERS_UNAVAILABLE" },
  });
  expect(activities.persistHotelResults).toHaveBeenCalledWith(
    expect.objectContaining({
      supplierAStatus: "FAILED",
      supplierBStatus: "FAILED",
    }),
  );
  expect(activities.cacheHotelResults).not.toHaveBeenCalled();
});

it("retries transient activity failures and returns complete results", async () => {
  const flaky = jest
    .fn()
    .mockRejectedValueOnce(new Error("Transient"))
    .mockResolvedValueOnce([hotel]);
  await expect(
    execute(fixtures({ fetchSupplierAHotels: flaky })),
  ).resolves.toMatchObject({ partial: false });
  expect(flaky).toHaveBeenCalledTimes(2);
});

it("returns an existing cached snapshot without invoking either supplier", async () => {
  const activities = fixtures({
    readHotelCache: async () => ({ partial: false, hotels: [] }),
  });
  await expect(execute(activities)).resolves.toEqual({
    partial: false,
    hotels: [],
  });
  expect(activities.fetchSupplierAHotels).not.toHaveBeenCalled();
  expect(activities.fetchSupplierBHotels).not.toHaveBeenCalled();
});
