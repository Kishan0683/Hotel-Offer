import { createClient } from "redis";
import { normalizeName } from "../services/aggregate";
import type { CachedHotels, Hotel } from "../types/hotels";
import type { HotelQuery } from "../validators/query";

const read = `
local function miss()
  if ARGV[3] then
    local current = redis.call('GET', KEYS[4])
    local pending = ARGV[3] .. ':pending'
    local time = redis.call('TIME')
    local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
    if tonumber(ARGV[4]) > now and (not current or current < ARGV[3]) then
      redis.call('SET', KEYS[4], pending, 'PXAT', ARGV[4])
    end
  end
  return nil
end
local metadata = redis.call('GET', KEYS[3])
if not metadata then return miss() end
local snapshot = cjson.decode(metadata)
if redis.call('ZCARD', KEYS[1]) ~= snapshot.count or redis.call('HLEN', KEYS[2]) ~= snapshot.count
then return miss() end
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], ARGV[1], ARGV[2])
local result = {snapshot.partial and 1 or 0}
if #ids > 0 then
  local hotels = redis.call('HMGET', KEYS[2], unpack(ids))
  for _, hotel in ipairs(hotels) do
    if not hotel then return miss() end
    table.insert(result, hotel)
  end
end
return result
`;

const replace = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local expires = tonumber(ARGV[1])
if expires <= now then return 0 end
local version = redis.call('GET', KEYS[4])
if version ~= ARGV[2] .. ':pending' then return 0 end
redis.call('DEL', KEYS[1], KEYS[2])
for i = 4, #ARGV, 3 do
  redis.call('ZADD', KEYS[1], ARGV[i + 1], ARGV[i])
  redis.call('HSET', KEYS[2], ARGV[i], ARGV[i + 2])
end
redis.call('PEXPIREAT', KEYS[1], expires)
redis.call('PEXPIREAT', KEYS[2], expires)
redis.call('SET', KEYS[3], ARGV[3], 'PXAT', expires)
redis.call('SET', KEYS[4], ARGV[2] .. ':published', 'KEEPTTL')
return 1
`;

export type Redis = ReturnType<typeof createClient>;

const cacheKeys = (city: string) => {
  const prefix = "hotels:{" + city + "}:";
  return ["prices", "details", "metadata", "version"].map(
    (suffix) => prefix + suffix,
  );
};

// Fixed-width UTF-16 code units make Redis tie ordering match the workflow comparator.
const hotelKey = (name: string) =>
  normalizeName(name)
    .split("")
    .map((unit) => unit.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("");

export class HotelCache {
  constructor(private readonly redis: Redis) {}

  get({ city, minPrice, maxPrice }: HotelQuery): Promise<CachedHotels | null> {
    return this.read(city, [
      minPrice?.toString() ?? "-inf",
      maxPrice?.toString() ?? "+inf",
    ]);
  }

  prepare(
    city: string,
    version: string,
    reservationDeadline: number,
  ): Promise<CachedHotels | null> {
    return this.read(city, [
      "-inf",
      "+inf",
      version,
      String(reservationDeadline),
    ]);
  }

  private async read(
    city: string,
    args: string[],
  ): Promise<CachedHotels | null> {
    const result = (await this.redis.eval(read, {
      keys: cacheKeys(city),
      arguments: args,
    })) as [number, ...string[]] | null;
    if (!result) return null;
    const [partial, ...details] = result;
    return {
      partial: partial === 1,
      hotels: details.map((entry) => JSON.parse(entry) as Hotel),
    };
  }

  async put(
    city: string,
    snapshot: CachedHotels,
    expiresAt: number,
    version: string,
  ): Promise<void> {
    await this.redis.eval(replace, {
      keys: cacheKeys(city),
      arguments: [
        String(expiresAt),
        version,
        JSON.stringify({
          partial: snapshot.partial,
          count: snapshot.hotels.length,
        }),
        ...snapshot.hotels.flatMap((hotel) => [
          hotelKey(hotel.name),
          String(hotel.price),
          JSON.stringify(hotel),
        ]),
      ],
    });
  }
}
