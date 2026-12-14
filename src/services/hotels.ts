import type { Logger } from "pino";
import type { HotelCache } from "../repositories/cache";
import type { HotelQuery } from "../validators/query";
import { HttpError } from "../utils/errors";
import { errorInfo } from "../config/logger";

export class HotelService {
  constructor(
    private readonly cache: HotelCache,
    private readonly aggregate: (
      city: string,
      requestId: string,
    ) => Promise<unknown>,
  ) {}

  async list(query: HotelQuery, requestId: string, logger: Logger) {
    const log = logger.child({
      city: query.city,
      workflowId: "aggregate-hotels:" + query.city,
    });
    const read = async () => {
      try {
        return await this.cache.get(query);
      } catch (error) {
        log.warn({ error: errorInfo(error) }, "Hotel cache read failed");
        throw new HttpError(
          503,
          "CACHE_UNAVAILABLE",
          "Hotel cache is unavailable",
        );
      }
    };
    const cached = await read();
    log.info(
      { cache: cached ? "hit" : "miss", hotelCount: cached?.hotels.length },
      "Hotel cache lookup",
    );
    if (cached) return cached;
    // A snapshot can expire or be invalidated between workflow completion and the final read.
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.aggregate(query.city, requestId);
      const loaded = await read();
      if (loaded) return loaded;
    }
    throw new HttpError(
      503,
      "CACHE_UNAVAILABLE",
      "Hotel snapshot is unavailable",
    );
  }
}
