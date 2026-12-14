import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { fetchHotels } from "../../src/suppliers/http";

async function againstSupplier(send: (response: ServerResponse) => void) {
  const server = createServer((_request, response) => send(response)).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  try {
    const { port } = server.address() as AddressInfo;
    return await fetchHotels("http://127.0.0.1:" + port, "A", "delhi", 2000);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it("rejects an oversized streaming payload before parsing it", async () => {
  await expect(
    againstSupplier((response) => {
      response.write(" ".repeat(96 * 1024));
      response.end(" ".repeat(40 * 1024) + "[]");
    }),
  ).rejects.toMatchObject({
    type: "INVALID_SUPPLIER_PAYLOAD",
    nonRetryable: true,
    message: "Supplier snapshot exceeds the response size limit",
  });
});

it.each([
  Buffer.from([0x5b, 0xff, 0x5d]),
  JSON.stringify([
    {
      hotelId: "one",
      name: "\ud800",
      city: "delhi",
      price: 22,
      commissionPct: 5,
    },
  ]),
])("rejects invalid Unicode in supplier data", async (payload) => {
  await expect(
    againstSupplier((response) => response.end(payload)),
  ).rejects.toMatchObject({
    type: "INVALID_SUPPLIER_PAYLOAD",
    nonRetryable: true,
  });
});
