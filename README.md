# DispatchIQ

**A Production-Inspired Distributed Background Job Processing Platform**

DispatchIQ is a full-stack monorepo task-orchestration platform built with **Node.js 24**, **Express 5**, **PostgreSQL 17**, **Prisma ORM 7**, **React 19**, **Vite 8**, and **Tailwind CSS v4**. It implements transactional PostgreSQL job queues (`FOR UPDATE SKIP LOCKED`), distributed workers with heartbeats and crash recovery, bounded execution timeouts, exponential backoff retries, Dead Letter Queue (DLQ) replay, API-key authentication, Prometheus observability, and a dark-first operational web dashboard.

> **MVP Handler Note:** `EMAIL`, `WEBHOOK`, and `REPORT_GENERATION` job handlers intentionally run deterministic **simulated execution** inside the worker runtime (validating payloads, checking cooperative `AbortSignal` timeouts, tracking attempts, retries, redacted errors, and audit logs in PostgreSQL) without sending real external emails, outbound HTTP webhooks, or writing report files.

---

## Architecture

```mermaid
flowchart LR
  Clients["Browser / Programmatic Clients"] -->|HTTPS + JWT / X-API-Key| Web["React 19 SPA (Nginx :8080 / Static CDN)"]
  Clients -->|Direct REST / Prometheus Scrape| API["Express 5 REST API (:3000)"]
  Web -->|"Proxy /api/v1/* & = /health"| API
  API -->|"Transactions & Idempotency"| DB[("PostgreSQL 17 (:5433)")]
  DB -->|"FOR UPDATE SKIP LOCKED"| WorkerA["Worker Process A"]
  DB -->|"FOR UPDATE SKIP LOCKED"| WorkerB["Worker Process B"]
  WorkerA --> Handlers["Simulated Handler Registry (EMAIL | WEBHOOK | REPORT_GENERATION)"]
  WorkerB --> Handlers
```

---

## Technology Stack

| Layer                | Technology                                                                                                |
| :------------------- | :-------------------------------------------------------------------------------------------------------- |
| **Language**         | JavaScript (ES Modules, Node.js 24)                                                                       |
| **Backend API**      | Express 5, Zod, Helmet, CORS, Express Rate Limit, Pino, JSON Web Tokens, bcryptjs                         |
| **Database & Queue** | PostgreSQL 17, Prisma ORM 7 (`@prisma/adapter-pg` + `pg`)                                                 |
| **Worker Runtime**   | Standalone Node.js 24 worker processes (`FOR UPDATE SKIP LOCKED`)                                         |
| **Frontend**         | React 19, Vite 8, React Router 7, Tailwind CSS v4, Vitest + React Testing Library                         |
| **Observability**    | Structured Pino HTTP/lifecycle logging, Admin metrics API, Prometheus `0.0.4` endpoint                    |
| **Packaging & CI**   | Multi-stage Dockerfiles (`node:24-alpine`, `nginxinc/nginx-unprivileged`), Docker Compose, GitHub Actions |

---

## Distributed PostgreSQL Queue & Reliability Guarantees

### Job Lifecycle State Machine

```mermaid
stateDiagram-v2
  [*] --> SCHEDULED: Future availableAt
  [*] --> QUEUED: Immediate availableAt
  SCHEDULED --> PROCESSING: Eligible & claimed by worker
  QUEUED --> PROCESSING: Claimed via FOR UPDATE SKIP LOCKED
  PROCESSING --> COMPLETED: Handler succeeds (attempt & ownership guard)
  PROCESSING --> RETRYING: Handler fails or times out (attempts left)
  RETRYING --> PROCESSING: Backoff elapsed & re-claimed
  PROCESSING --> DEAD_LETTER: Attempts exhausted
  DEAD_LETTER --> QUEUED: Atomic manual DLQ retry (+1 maxAttempts)
  SCHEDULED --> CANCELLED: Owner cancellation
  QUEUED --> CANCELLED: Owner cancellation
  RETRYING --> CANCELLED: Owner cancellation
```

- **Concurrency Control (`FOR UPDATE SKIP LOCKED`):** Workers claim eligible jobs (`status IN ('SCHEDULED', 'QUEUED', 'RETRYING')` and `availableAt <= NOW()`) transactionally using `FOR UPDATE SKIP LOCKED`, preventing double execution across concurrent worker instances.
- **Idempotency Guarantees:** User-scoped `(userId, idempotencyKey)` uniqueness prevents duplicate job creation under concurrent identical submissions, safely catching Prisma `P2002` races and returning the existing job while isolating accounts.
- **Bounded Execution Timeouts & Late-Completion Guard:** Each attempt executes under `WORKER_EXECUTION_TIMEOUT_MS` with a cooperative `AbortSignal`. Timed-out attempts record `TIMED_OUT` status; transactional ownership guards (`lockedByWorkerId` + `PROCESSING` check) prevent a slow late-completing handler from overwriting a recovered or reassigned job.
- **Retry & Exponential Backoff:** Transient failures reschedule with exponential backoff (`WORKER_RETRY_BASE_DELAY_MS` up to `WORKER_RETRY_MAX_DELAY_MS`). Exhausted jobs transition to `DEAD_LETTER`.
- **Dead Letter Queue (DLQ):** Exhausted jobs remain inspectable with full attempt and redacted audit history (`GET /api/v1/jobs/dead-letter`) and support transactional manual replay (`POST /api/v1/jobs/:jobId/retry`) with concurrency-conflict protection (`409 JOB_STATE_CONFLICT`).
- **Worker Heartbeats & Crash Recovery:** Workers emit periodic heartbeats (`WORKER_HEARTBEAT_INTERVAL_MS`). Any worker missing heartbeats past the unified `WORKER_STALE_AFTER_MS` threshold (default `30000` ms across API metrics, worker health checks, and recovery) is marked `UNHEALTHY` and its locked `PROCESSING` jobs are reclaimed safely.

---

## Security & Authentication

- **JWT & Refresh Token Rotation:** Short-lived signed `accessToken` + hashed opaque `refreshToken` stored in PostgreSQL with rotation, logout revocation, and single-flight frontend refresh protection.
- **API Keys (`X-API-Key`):** Cryptographically random keys stored as SHA-256 hashes, displayed once at creation, scoped strictly to `POST /api/v1/jobs`, and revocable immediately (`POST /api/v1/api-keys/:apiKeyId/revoke`).
- **Role-Based Access Control (RBAC):** `USER` accounts manage only their own jobs and keys; `ADMIN` endpoints (`/api/v1/metrics*`, `/api/v1/dashboard/*`, `/api/v1/workers/*`) reject non-administrators with `403`.
- **Secret Redaction & Input Validation:** Request/worker logs and persisted error messages pass through `redactSensitiveData` (scrubbing Bearer tokens, JWTs, API keys, DB credentials, and passwords). All inputs are validated by Zod schemas.
- **Frontend Token-Storage Tradeoff:** Because the existing backend auth endpoints return `{ accessToken, refreshToken }` in JSON rather than `HttpOnly` refresh cookies, `apps/web` holds `accessToken` strictly in memory and keeps `refreshToken` in tab-scoped `sessionStorage` so browser reloads restore sessions without writing secrets to `localStorage`. Production builds pair with strict `Content-Security-Policy` headers (`script-src 'self'`).

---

## Prometheus Observability

`GET /api/v1/metrics/prometheus` (`ADMIN` Bearer JWT required) serves standard `text/plain; charset=utf-8; version=0.0.4` metrics using bounded low-cardinality labels (`status`, `outcome`, `window`, `metric`) with zero user IDs, job payloads, worker hostnames, or secrets:

- `dispatchiq_jobs_total{status}`
- `dispatchiq_queue_pending_jobs`, `dispatchiq_queue_claimable_jobs`, `dispatchiq_queue_oldest_claimable_age_seconds`
- `dispatchiq_workers_total{status}`, `dispatchiq_workers_active`, `dispatchiq_workers_available`, `dispatchiq_workers_stale`
- `dispatchiq_job_attempts_total{status}`, `dispatchiq_job_execution_rate_percent{outcome}`
- `dispatchiq_job_execution_avg_duration_seconds`, `dispatchiq_job_queue_latency_avg_seconds`, `dispatchiq_job_queue_latency_max_seconds`
- `dispatchiq_throughput_window_total{window,metric}`

---

## Dashboard Screenshots

|                Login                 |                  Workspace Overview                  |
| :----------------------------------: | :--------------------------------------------------: |
| ![Login](docs/screenshots/login.png) | ![Workspace Overview](docs/screenshots/overview.png) |

|      Jobs & Live Worker Execution       |          Job Detail & Audit Timeline           |
| :-------------------------------------: | :--------------------------------------------: |
| ![Jobs List](docs/screenshots/jobs.png) | ![Job Detail](docs/screenshots/job-detail.png) |

|                   Dead Letter Queue                    |             API Key Management             |
| :----------------------------------------------------: | :----------------------------------------: |
| ![Dead Letter Queue](docs/screenshots/dead-letter.png) | ![API Keys](docs/screenshots/api-keys.png) |

|              Admin Metrics & Analytics               |              Worker Monitoring & Inspection              |
| :--------------------------------------------------: | :------------------------------------------------------: |
| ![Admin Metrics](docs/screenshots/admin-metrics.png) | ![Worker Monitoring](docs/screenshots/admin-workers.png) |

---

## API Reference

| Domain          | Endpoints                                                                                                                                                               | Auth                                                 |
| :-------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------- |
| Health & Meta   | `GET /`, `GET /health`                                                                                                                                                  | Public (`GET /health` bypasses client rate limiter)  |
| Auth            | `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me`                                 | Public / Bearer JWT (`/me`)                          |
| Jobs & DLQ      | `POST /api/v1/jobs`, `GET /api/v1/jobs`, `GET /api/v1/jobs/dead-letter`, `GET /api/v1/jobs/:jobId`, `POST /api/v1/jobs/:jobId/cancel`, `POST /api/v1/jobs/:jobId/retry` | Bearer JWT (plus `X-API-Key` on `POST /api/v1/jobs`) |
| API Keys        | `GET /api/v1/api-keys`, `POST /api/v1/api-keys`, `POST /api/v1/api-keys/:apiKeyId/revoke`                                                                               | Bearer JWT                                           |
| Admin Metrics   | `GET /api/v1/metrics`, `GET /api/v1/metrics/prometheus`                                                                                                                 | Bearer JWT (`ADMIN`)                                 |
| Admin Dashboard | `GET /api/v1/dashboard/overview`, `GET /api/v1/dashboard/system-health`                                                                                                 | Bearer JWT (`ADMIN`)                                 |
| Admin Workers   | `GET /api/v1/workers`, `GET /api/v1/workers/health`, `GET /api/v1/workers/:workerId`                                                                                    | Bearer JWT (`ADMIN`)                                 |

---

## Local Development & Production Docker

### Local Development

```bash
npm install
cp .env.example .env
# Set DATABASE_URL (port 5433 for compose postgres) and JWT_ACCESS_SECRET (>= 32 chars)

docker compose up -d postgres
npm run prisma:generate
npm run prisma:migrate:deploy --workspace=@dispatchiq/database
npm run prisma:seed

npm run dev:api     # http://localhost:3000
npm run dev:worker  # Background worker
npm run dev:web     # http://localhost:5173 (proxies /api/v1 & /health)
```

### Full-Stack Production Docker Compose

All runtime images run as non-root (`node` UID `1000` in API/worker, `nginx` UID `101` in web) with no embedded `.env` or secrets. An isolated `migrate` service runs `prisma migrate deploy` before `api` and `worker` start:

```bash
docker compose up -d --build
# Frontend + Nginx reverse proxy: http://localhost:8080
# API: http://localhost:3000
# PostgreSQL 17: 127.0.0.1:5433 (preserves dispatchiq_postgres_data volume)
```

To run the local worker against a cloud database without affecting local development `.env`, create an untracked `.env.worker.cloud` from [.env.worker.cloud.example](.env.worker.cloud.example).

---

## Environment Variables

See [.env.example](.env.example), [apps/web/.env.example](apps/web/.env.example), and [.env.worker.cloud.example](.env.worker.cloud.example):

- **Database & API:** `DATABASE_URL`, `NODE_ENV`, `PORT`, `CORS_ORIGIN`, `COMPOSE_CORS_ORIGIN`, `TRUST_PROXY_HOPS`
- **Auth:** `JWT_ACCESS_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `REFRESH_TOKEN_EXPIRES_DAYS`, `BCRYPT_ROUNDS`
- **Worker & Recovery:** `WORKER_HOSTNAME`, `WORKER_POLL_INTERVAL_MS`, `WORKER_HEARTBEAT_INTERVAL_MS`, `WORKER_EXECUTION_TIMEOUT_MS`, `WORKER_RETRY_BASE_DELAY_MS`, `WORKER_RETRY_MAX_DELAY_MS`, `WORKER_RECOVERY_INTERVAL_MS`, `WORKER_STALE_AFTER_MS`, `WORKER_RECOVERY_BATCH_LIMIT`
- **Rate Limits:** `API_RATE_LIMIT_*`, `LOGIN_RATE_LIMIT_*`, `REGISTRATION_RATE_LIMIT_*`, `REFRESH_RATE_LIMIT_*`
- **Frontend:** `VITE_API_BASE_URL`

---

## Testing & CI Verification

Verified local test baseline:

- **889 / 889 unit tests** passing (`npm test` across API, worker, shared, validation, and frontend workspaces — including **18 / 18** React Testing Library frontend tests)
- **7 / 7 PostgreSQL integration tests** passing (`npm run test:integration`)

```bash
npm test
npm test --workspace=@dispatchiq/web
npm run test:integration
npm run lint
npm run format:check
npm run prisma:validate
npm run build --workspace=@dispatchiq/web
```

See [scripts/verify-fullstack.mjs](scripts/verify-fullstack.mjs) for reproducible Playwright Chromium end-to-end verification and [.github/workflows/ci.yml](.github/workflows/ci.yml) for the GitHub Actions CI pipeline.

---

## Known Security Advisories & Runtime Mitigation

- `npm audit --omit=dev` reports **3 high-severity upstream advisories** on `effect <=3.22.0` (`GHSA-7589-6fvf-x4pw` ReDoS) pulled via `@prisma/client` optional peer `prisma -> @prisma/config -> effect` (non-breaking fix unavailable without downgrading Prisma to `6.x`).
- **Docker Runtime Mitigation:** `apps/api/Dockerfile` and `apps/worker/Dockerfile` prune `prisma`, `@prisma/config`, `effect`, `@prisma/engines`, `@prisma/studio-core`, and `@prisma/dev` in their build stages so final runtime containers contain **zero** exposure to the Prisma CLI dependency chain. Only the short-lived `migrate` container invokes `prisma`.

---

## Live Zero-Cost Production Deployment (₹0)

- **GitHub Repository:** https://github.com/amitshahworks/DispatchIQ
- **Frontend (Cloudflare Pages Free):** https://dispatchiq-4p6.pages.dev
- **Backend API (Render Free Web Service):** https://dispatchiq-api-ewl9.onrender.com (Health check: `GET /health`)
- **Database (Neon Free PostgreSQL 17, AWS Singapore):** `dispatchiq` (strict `sslmode=verify-full&channel_binding=require`)
- **CI Status:** [DispatchIQ CI](https://github.com/amitshahworks/DispatchIQ/actions) (Lint, Prettier, Prisma validate, 889 unit tests, 18 frontend tests, 7 PostgreSQL 17 integration tests, production Docker builds, dependency vulnerability audit)

### Running the Local Cloud Worker Against Neon

Because Render Free does not support continuous background workers, worker execution against the live cloud database runs cleanly from a local worker process using an untracked `.env.worker.cloud` file (copied from [.env.worker.cloud.example](.env.worker.cloud.example)):

```bash
# Start worker connected to Neon cloud database (ensure sslmode=verify-full)
node --env-file=.env.worker.cloud apps/worker/src/worker.js

# Stop cleanly with Ctrl+C (SIGINT) or SIGTERM to mark worker OFFLINE and conserve Neon CU-hours
```

When the local worker is stopped, the live web frontend and Render API remain operational: submitted jobs safely persist in Neon as `QUEUED` or `SCHEDULED` until a worker connects to claim and process them.

---

## Free-Tier Deployment Limitations

- **Neon Free PostgreSQL:** $0/mo, no card required, 1 GB storage, 100 CU-hours/mo, scales to zero after 5 min idle (cold start on wake; frequent worker polling consumes CU-hours).
- **Cloudflare Pages Free:** $0/mo, unlimited static bandwidth/requests, commercial use allowed (`apps/web` includes `_redirects` and `_headers` for SPA routing and CSP).
- **Render Free Web Service:** $0/mo for HTTP web services only (512 MB RAM, spins down after 15 min idle, ~1 min cold start); **no free background workers** ($7/mo Starter minimum). Continuous free cloud worker execution without a payment card is not available on Render Free—when a local or external worker is offline, submitted jobs remain safely `QUEUED` / `SCHEDULED` in PostgreSQL until a worker connects.
- **Oracle Cloud Always Free:** $0/mo A1 Flex ARM VMs capable of running the full Compose stack continuously, but requires credit/debit card verification at signup and enforces capacity + idle reclamation limits.

---

## License

This project is licensed under the MIT License.
