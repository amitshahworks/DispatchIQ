# DispatchIQ — Project Status

> Reflects verified repository state and completed MVP deliverables prior to GitHub Actions & cloud deployment.

## Current Milestone

**Stage 4 Completed — MVP Feature-Complete & Docker/CI Ready**

## Completed Phases & Stages

- Phase 1 — Repository Foundation ✅
- Phase 2 — Database Schema & Migration ✅
- Phase 3 — Development Seed Data ✅
- Phase 4 — Security & Authentication Foundation ✅
- Phase 5A — API Foundation ✅
- Phase 5B — Authentication & Authorization ✅
- Phase 6 — Job Management API ✅
- Phase 7 — Distributed Worker Runtime ✅
- Phase 8 — API Keys & Unified Authentication ✅
- Phase 9 — Metrics & Observability (JSON + Prometheus `0.0.4`) ✅
- Phase 10 — Worker Management API ✅
- Phase 11 — Admin Dashboard API ✅
- Phase 12 — Production & Security Hardening (Pino correlation, secret redaction, execution timeouts, concurrent idempotency `P2002`, atomic `JOB_CANCELLED`, Zod payload validation, rate limiting, unified stale-worker thresholds) ✅
- Stage 1 — Dead Letter Queue API Completion (`listDeadLetterJobs`, `retryDeadLetterJob`) & PostgreSQL Integration Baseline ✅
- Stage 2 — Backend Security & Reliability Hardening ✅
- Stage 3 — Complete React 19 Operational Web Dashboard & Vitest/RTL Suite ✅
- Stage 4 — Isolated Chromium Full-Stack E2E Verification, Multi-Stage Docker Packaging, Full-Stack Docker Compose, Prometheus Observability & GitHub Actions CI ✅

## Verified Local Baseline

- Unit tests (`npm test`): **889 / 889 passed** (64 test files, including **18 / 18** `@dispatchiq/web` tests)
- PostgreSQL integration tests (`npm run test:integration`): **7 / 7 passed**
- Isolated headless Chromium E2E (`verify-fullstack.mjs`): **Passed** (0 console, page, or 5xx errors; 10 screenshots preserved in `docs/screenshots/`)
- Formatting, ESLint (`0` errors), Prisma validation, Vite production build, Docker image builds (`api`, `worker`, `web`, `migrate`), and Docker Compose health + worker execution: **All passed**

## Intentionally Scoped MVP Decisions & Advisories

- Job handlers (`EMAIL`, `WEBHOOK`, `REPORT_GENERATION`) execute **simulated MVP workloads** in PostgreSQL without external SMTP/HTTP/file side effects.
- `npm audit --omit=dev` retains **3 upstream high-severity advisories** on Prisma CLI dependency `effect <=3.22.0`; production `api` and `worker` Docker images exclude `prisma`, `@prisma/config`, and `effect`.
- Frontend holds `accessToken` in memory and `refreshToken` in `sessionStorage` to preserve the JSON auth contract safely without `localStorage`.
