# Hotel Offer Orchestrator

An Express API that aggregates two hotel supplier snapshots through Temporal, stores the offers and their winners in MySQL, and serves inclusive price searches from Redis. Delhi has two overlapping properties and one unique property from each supplier. Mumbai demonstrates a second city. Requests for an unknown city return an empty array.

## Run with Docker Compose

Use Docker Engine or Docker Desktop with Compose v2. Copy `.env.example` to `.env` and set `MYSQL_PASSWORD`, `MYSQL_ROOT_PASSWORD`, and `TEMPORAL_MYSQL_ROOT_PASSWORD` to three distinct, URL-safe random values. For example, run `openssl rand -hex 24` once per value. On Windows, the following PowerShell block creates the file and fills all three values. Compose sets the application connection addresses on its internal network.

```powershell
if (Test-Path .env) { throw '.env already exists' }
Get-Content .env.example | ForEach-Object {
  if ($_ -match '^(MYSQL_PASSWORD|MYSQL_ROOT_PASSWORD|TEMPORAL_MYSQL_ROOT_PASSWORD)=$') {
    $Matches[1] + '=' + [Guid]::NewGuid().ToString('N')
  } else {
    $_
  }
} | Set-Content -Encoding ascii .env
```

```sh
docker compose config --quiet
docker compose up --build -d
docker compose ps
curl http://localhost:3000/health
curl 'http://localhost:3000/api/hotels?city=delhi'
```

Use `curl.exe` for these HTTP commands in Windows PowerShell.

The API listens on [localhost:3000](http://localhost:3000) and Temporal UI on [localhost:8080](http://localhost:8080). The application MySQL, Temporal MySQL, Redis, and Temporal gRPC ports are private to the Compose network. The migration service applies the checked-in migrations before the API or worker starts. The Temporal schema job creates or updates its persistence and visibility databases on a separate MySQL instance. The namespace job ensures the default namespace exists before the API, worker, and UI start. API and worker share a non-root runtime image.

## API

| Method and path         | Parameters                                                | Result                                                                  |
| ----------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /api/hotels`       | Required `city`, optional `minPrice`, optional `maxPrice` | Array of cheapest offers                                                |
| `GET /supplierA/hotels` | Required `city`                                           | Supplier A's static snapshot                                            |
| `GET /supplierB/hotels` | Required `city`                                           | Supplier B's static snapshot                                            |
| `GET /health`           |                                                           | API, MySQL, Redis, Temporal namespace, and both supplier health results |

City matching is case-insensitive and collapses whitespace. Price bounds are inclusive and accept non-negative decimal notation. The API compares bounds as entered and rounds them inward to the cent before sending them to Redis, matching the precision of stored offers. Duplicate parameters, unknown parameters, malformed encoding, reversed ranges, and invalid prices return HTTP 400. Every response includes an `X-Request-Id`.

```sh
curl 'http://localhost:3000/api/hotels?city=delhi&minPrice=5000&maxPrice=6000'
curl 'http://localhost:3000/api/hotels?city=delhi&minPrice=5340&maxPrice=5340'
curl 'http://localhost:3000/supplierB/hotels?city=mumbai'
```

The first request returns this array.

```json
[
  {
    "name": "Holtin",
    "price": 5340,
    "supplier": "Supplier B",
    "commissionPct": 20
  },
  {
    "name": "Radison",
    "price": 5900,
    "supplier": "Supplier A",
    "commissionPct": 13
  }
]
```

Without bounds, Delhi also includes Marriott at 7200 from Supplier B and Taj at 8500 from Supplier A. An unavailable supplier produces HTTP 200 with `X-Partial-Results: true` when the other supplier succeeds. When both suppliers fail, aggregation returns HTTP 503. Health reports `degraded` with HTTP 200 when one supplier is down and `unhealthy` with HTTP 503 when a critical dependency or both suppliers are down. API failures use a consistent error envelope. Other status codes include 404 for unknown paths, 500 for unexpected application errors, and 504 for deadlines.

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "minPrice must be less than or equal to maxPrice"
  }
}
```

## Architecture and request lifecycle

```mermaid
flowchart LR
  Caller --> API[Express API]
  API --> Redis[(Redis)]
  API --> Temporal[Temporal server]
  Worker[Temporal worker] --> Temporal
  Worker -->|parallel HTTP| A[Supplier A route]
  Worker -->|parallel HTTP| B[Supplier B route]
  Worker --> DB[(Application MySQL)]
  Worker --> Redis
  Temporal --> TDB[(Temporal MySQL)]
```

1. Express validates the query with Zod and reads the city snapshot from Redis.
2. On a miss, the API starts or joins `aggregateHotelsWorkflow` with the ID `aggregate-hotels:<city>`. Temporal joins a running execution and permits a new run after completion. The worker checks Redis once more to handle an intervening cache fill and reserves cache publication for the new execution on a miss.
3. `fetchSupplierAHotels` and `fetchSupplierBHotels` run concurrently over HTTP. Each response is capped at 128 KiB before JSON parsing and validated in its activity. Timeouts and transient failures use bounded retries. Permanent HTTP and payload failures skip retries.
4. The workflow selects one winner per normalized name with a `Map`. Lowest raw price wins, then higher commission, then Supplier A. The response preserves the original winning name and orders results by price and normalized name.
5. `persistHotelResults` writes a transaction and converts Prisma Decimal values when building the response. `cacheHotelResults` publishes the resulting snapshot. The API queries Redis for the final response after a miss, including for a price-filtered request.

The HTTP deadline applies to the caller. Temporal can finish the workflow after that caller receives a timeout, which allows later requests to benefit from the cached result. Pino emits structured request and activity logs. Temporal uses workflow-safe logging during orchestration.

## MySQL and Redis

MySQL is the durable store for supplier observations, current winners, and workflow outcomes. Redis provides short-lived responses and indexed price lookups without querying MySQL on each request.

| Model            | Relationships and constraints                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `Hotel`          | Unique city and normalized name. Has many supplier offers and at most one current winner.                                                   |
| `SupplierOffer`  | Unique hotel, supplier, and supplier hotel ID. Stores decimal price and commission, availability, and the last fetch timestamp.             |
| `BestHotelOffer` | One row per hotel. A composite foreign key ensures the winning offer belongs to that hotel. Stores decimal values and the aggregation time. |
| `AggregationRun` | Primary key is the Temporal run ID. Records workflow ID, city, each supplier status, overall status, count, and timestamps.                 |

The run row and snapshot writes commit together in a serializable transaction. Retrying the same run returns the committed snapshot without writing duplicates. A successful supplier's new snapshot marks its missing offers unavailable. A failed supplier's observations retain their existing availability and timestamps. The current best view represents the suppliers that succeeded in that run. If both fail, the last persisted winners survive and the failed run is recorded whenever MySQL is available.

Redis uses a sorted set at `hotels:{city}:prices`, a details hash, and a metadata string. A single Lua read uses `ZRANGEBYSCORE` with inclusive bounds and infinity for any omitted boundary, then `HMGET` only for matching identifiers. An atomic Lua write replaces old keys and sets a common absolute expiration. Metadata distinguishes a successful empty snapshot from a miss. A cache write retry preserves the original expiration. A separate reservation key admits publication only from the latest run to start on a cache miss, including runs where both suppliers subsequently fail. A delayed older cache activity therefore cannot publish after a newer failed run. Equal-price entries use identifiers ordered by the same normalized-name comparison as the workflow.

## Configuration

Configuration is parsed at startup. The default values below apply to host-side processes unless Compose supplies container-specific addresses.

| Variables                                                               | Default or purpose                                                          |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `DATABASE_URL`                                                          | Required host-side Prisma MySQL connection URL with URL-encoded credentials |
| `MYSQL_PASSWORD`, `MYSQL_ROOT_PASSWORD`, `TEMPORAL_MYSQL_ROOT_PASSWORD` | Required Compose credentials                                                |
| `PORT`, `WORKER_HEALTH_PORT`                                            | 3000 for API, 3001 for worker loopback readiness                            |
| `REDIS_URL`                                                             | `redis://127.0.0.1:6379`                                                    |
| `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `TEMPORAL_TASK_QUEUE`         | `127.0.0.1:7233`, `default`, `hotel-aggregation`                            |
| `SUPPLIER_BASE_URL`                                                     | API URL, defaults to the configured host API port                           |
| `SUPPLIER_HTTP_TIMEOUT_MS`, `SUPPLIER_ACTIVITY_TIMEOUT_MS`              | 2000 and 3000 ms. The activity timeout must exceed the HTTP timeout.        |
| `STORAGE_ACTIVITY_TIMEOUT_MS`, `ACTIVITY_ATTEMPTS`                      | 30000 ms and 3 attempts                                                     |
| `CACHE_TTL_SECONDS`, `PARTIAL_CACHE_TTL_SECONDS`                        | 300 and 30 seconds. The partial TTL must be shorter.                        |
| `REQUEST_TIMEOUT_MS`, `WORKFLOW_TIMEOUT_MS`, `HEALTH_TIMEOUT_MS`        | 45000, 60000, and 2500 ms                                                   |
| `SUPPLIER_A_FAIL`, `SUPPLIER_B_FAIL`                                    | `false`. Set to `true` to simulate HTTP 503.                                |
| `SUPPLIER_A_DELAY_MS`, `SUPPLIER_B_DELAY_MS`                            | 0 ms. Increase beyond the supplier HTTP deadline to simulate a timeout.     |
| `LOG_LEVEL`                                                             | `info`                                                                      |

## Local development and tests

Use Node.js 22.24.0 or later in the Node.js 22 LTS line and npm 10. For host-side development, provision MySQL 8.4 LTS, Redis 7.4+, and a Temporal service, then set the addresses in `.env`. The Temporal CLI can start a local development service with `temporal server start-dev`. Use a separate MySQL database for development migrations. Prisma's `migrate dev` also needs shadow database permissions.

```sh
npm ci
npm run db:deploy
npm run dev
# In a second terminal
npm run dev:worker
```

```sh
npm run db:migrate -- --name describe_change
npm run lint
npm run typecheck
npm run build
npm test
npm run test:coverage
```

`npm test` runs the unit tests, loopback supplier HTTP tests, and Temporal SDK tests. The workflow suite uses a real Temporal development server with controlled activity implementations. The SDK can download the executable or use an absolute path via `TEMPORAL_TEST_EXECUTABLE`. Set `TEMPORAL_TEST_ADDRESS` to reuse a running test server with the default namespace.

`npm run test:integration` runs the Express API and Temporal worker against real MySQL, Redis, and Temporal. Set `DATABASE_URL` to a dedicated migrated database whose name ends in `_test`. Set `REDIS_URL` to a dedicated nonzero logical DB, such as `redis://127.0.0.1:6379/15`. Start Temporal before running the suite. Its ephemeral test worker uses a dedicated task queue. The tests count Redis `ZRANGEBYSCORE` calls via `INFO commandstats` and verify persisted rows and concurrent requests. The fixtures use the Delhi keys on the selected test database.

## Postman and failure scenarios

Import `postman/Hotel-Offer-Orchestrator.postman_collection.json` into Postman. Set collection variable `baseUrl` to the API address. Run the **Healthy API** folder together. Run requests in **Supplier failure scenarios** individually under the corresponding simulation settings. With the API running on port 3000, the healthy folder can also run from the command line.

```sh
npx --yes --package=newman@6 -- newman run postman/Hotel-Offer-Orchestrator.postman_collection.json --folder 'Healthy API'
```

For example, to simulate Supplier A's failure, set `SUPPLIER_A_FAIL=true` and `SUPPLIER_B_FAIL=false` in `.env`, then recreate the application processes and clear only the Delhi test snapshot:

```sh
docker compose up -d --force-recreate api worker
docker compose exec redis redis-cli DEL 'hotels:{delhi}:prices' 'hotels:{delhi}:details' 'hotels:{delhi}:metadata'
curl -i 'http://localhost:3000/api/hotels?city=delhi'
```

Expect Supplier B's offers with the partial header. Swap the two flags for the inverse case. Set both flags to `true` to verify HTTP 503 and the absence of a new successful cache entry. Repeat the restart and cache reset between cases, and restore both flags to `false` afterward.

## Troubleshooting and deployment

| Symptom                                | What to inspect                                                                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Compose reports a missing variable     | Fill the three password values in `.env` without committing the file.                                                                                                                      |
| Migration or namespace setup fails     | Use `docker compose logs mysql migrate temporal-mysql temporal-schema temporal temporal-namespace`. Existing volumes retain their original MySQL accounts if environment passwords change. |
| Hotel requests time out                | Inspect the worker logs and the execution in Temporal UI. Confirm the namespace, task queue, and dependency states.                                                                        |
| Mock failure is invisible              | Wait for the cached snapshot to expire or clear its three keys after restarting the API.                                                                                                   |
| Health is degraded or unhealthy        | The `services` object identifies unavailable dependencies.                                                                                                                                 |
| Workflow tests cannot download the CLI | Set `TEMPORAL_TEST_EXECUTABLE` to a locally installed Temporal CLI binary.                                                                                                                 |

For deployment, build the `migrate` and `runtime` targets in CI. Inject secrets and endpoints at runtime, apply migrations once, and then roll out API and worker replicas separately. Before upgrading workers from the version without cache reservations, drain in-flight aggregation workflows so each run can publish with the protocol it started with. Put TLS and request shaping at the ingress and keep the mock supplier routes and administrative Temporal UI private. Use a managed Temporal service or a production Temporal deployment with a versioned schema rollout. The local Compose setup uses a single instance of each infrastructure service. For an existing deployment, back up both MySQL volumes and follow the upstream MySQL and Temporal upgrade paths before changing image versions.

The [interview guide](docs/INTERVIEW_GUIDE.md) walks through concurrency, retries, persistence, caching, and operational trade-offs. The synchronous API assumes supplier calls fit a request deadline. Redis availability is required for searches, and the database write and cache publication are two separate operations coordinated by Temporal retries. The mock catalog represents one implicit currency and supports deterministic normalized-name matching.

## Project layout

```text
src/
  app.ts, server.ts      Express entry points and process lifecycle
  config/                Environment, logging, and connections
  middlewares/           Request IDs, query parsing, errors
  repositories/          MySQL transaction and Redis scripts
  services/              Winner selection, hotel lookup, health
  suppliers/             Mock fixtures and HTTP client
  temporal/              API client, worker, activities, workflows
  types/, utils/, validators/
prisma/                  Schema and SQL migration
tests/                   Unit, workflow, and infrastructure integration suites
postman/                 Collection v2.1
docs/                    Interview guide
Dockerfile               Build, migration, and runtime targets
docker-compose.yml       Local topology
```
