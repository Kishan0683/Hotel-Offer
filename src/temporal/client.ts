import {
  ActivityFailure,
  ApplicationFailure,
  Client,
  TimeoutFailure,
  WorkflowFailedError,
} from "@temporalio/client";
import type { Config } from "../config/env";
import { HttpError } from "../utils/errors";
import type { aggregateHotelsWorkflow } from "./workflows";

export async function aggregateCity(
  client: Client,
  config: Config,
  city: string,
  requestId: string,
) {
  const workflowId = "aggregate-hotels:" + city;
  try {
    const handle = await client.workflow.start<typeof aggregateHotelsWorkflow>(
      "aggregateHotelsWorkflow",
      {
        workflowId,
        taskQueue: config.TEMPORAL_TASK_QUEUE,
        workflowIdConflictPolicy: "USE_EXISTING",
        workflowIdReusePolicy: "ALLOW_DUPLICATE",
        workflowExecutionTimeout: config.WORKFLOW_TIMEOUT_MS,
        args: [
          {
            city,
            supplierActivityTimeoutMs: config.SUPPLIER_ACTIVITY_TIMEOUT_MS,
            storageActivityTimeoutMs: config.STORAGE_ACTIVITY_TIMEOUT_MS,
            activityAttempts: config.ACTIVITY_ATTEMPTS,
          },
          requestId,
        ],
      },
    );
    return await handle.result();
  } catch (error) {
    if (error instanceof WorkflowFailedError) {
      const cause = error.cause;
      if (
        cause instanceof TimeoutFailure ||
        (cause instanceof ActivityFailure &&
          cause.cause instanceof TimeoutFailure)
      ) {
        throw new HttpError(
          504,
          "DEADLINE_EXCEEDED",
          "Hotel aggregation exceeded its deadline",
        );
      }
      if (
        cause instanceof ApplicationFailure &&
        cause.type === "SUPPLIERS_UNAVAILABLE"
      ) {
        throw new HttpError(
          503,
          "SUPPLIERS_UNAVAILABLE",
          "Both hotel suppliers are unavailable",
        );
      }
      throw new HttpError(
        503,
        "AGGREGATION_UNAVAILABLE",
        "Hotel aggregation could not complete",
      );
    }
    throw new HttpError(
      503,
      "TEMPORAL_UNAVAILABLE",
      "Hotel orchestration is unavailable",
    );
  }
}
