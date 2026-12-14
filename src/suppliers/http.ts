import { ApplicationFailure } from "@temporalio/activity";
import type { Supplier, SupplierHotel } from "../types/hotels";
import { supplierHotels } from "../validators/supplier";

const MAX_SUPPLIER_BYTES = 128 * 1024;

async function readPayload(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const reader = response.body?.getReader();
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_SUPPLIER_BYTES) {
          void reader.cancel().catch(() => undefined);
          throw ApplicationFailure.nonRetryable(
            "Supplier snapshot exceeds the response size limit",
            "INVALID_SUPPLIER_PAYLOAD",
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks, bytes),
    );
    return JSON.parse(text) as unknown;
  } catch {
    throw ApplicationFailure.nonRetryable(
      "Supplier response is not valid UTF-8 JSON",
      "INVALID_SUPPLIER_PAYLOAD",
    );
  }
}

export async function fetchHotels(
  baseUrl: string,
  supplier: Supplier,
  city: string,
  timeoutMs: number,
  cancellation?: AbortSignal,
  requestId?: string,
): Promise<SupplierHotel[]> {
  const url = new URL("/supplier" + supplier + "/hotels", baseUrl);
  url.searchParams.set("city", city);
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = cancellation
    ? AbortSignal.any([timeout, cancellation])
    : timeout;
  const response = await fetch(url, {
    signal,
    redirect: "error",
    headers: requestId ? { "x-request-id": requestId } : {},
  });
  if (!response.ok) {
    await response.body?.cancel();
    const message = "Supplier returned HTTP " + response.status;
    if (
      response.status >= 400 &&
      response.status < 500 &&
      ![408, 429].includes(response.status)
    ) {
      throw ApplicationFailure.nonRetryable(message, "SUPPLIER_HTTP_ERROR");
    }
    throw new Error(message);
  }
  const payload = await readPayload(response);
  const parsed = supplierHotels.safeParse(payload);
  if (!parsed.success || parsed.data.some((hotel) => hotel.city !== city)) {
    throw ApplicationFailure.nonRetryable(
      "Supplier response does not match the expected snapshot",
      "INVALID_SUPPLIER_PAYLOAD",
    );
  }
  return parsed.data;
}
