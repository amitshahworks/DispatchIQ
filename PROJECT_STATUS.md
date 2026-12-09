# DispatchIQ — Project Status

> Reflects verified repository, CI, and live zero-cost cloud deployment status prior to `v1.0.0` release tagging.

## Current Milestone

**Stage 5 Complete — GitHub Published, CI Green & Live ₹0 Cloud Deployment Verified**

## Live Deployment Topology (₹0 Budget)

- **GitHub Repository:** https://github.com/amitshahworks/DispatchIQ
- **Frontend (Cloudflare Pages Free):** https://dispatchiq-4p6.pages.dev (`_redirects` SPA routing + strict CSP `_headers`)
- **Backend API (Render Free Web Service):** https://dispatchiq-api-ewl9.onrender.com (`apps/api/Dockerfile`, non-root `node` runtime, `CORS_ORIGIN=https://dispatchiq-4p6.pages.dev`)
- **Database (Neon Free PostgreSQL 17, AWS Singapore):** `dispatchiq` (`sslmode=verify-full&channel_binding=require`, 3 Prisma migrations applied)
- **Worker:** Local Node 24 worker via untracked `.env.worker.cloud` (`dispatchiq-local-mac-worker`), stopped gracefully when idle to conserve Neon CU-hours

## Completed Phases & Stages

- Phase 1–12 & Stages 1–4 — Full Monorepo API, Distributed Worker, Hardening, React 19 Operational Dashboard, Prometheus `0.0.4`, Multi-Stage Dockerfiles & Compose, GitHub Actions CI ✅
- Stage 5 — GitHub Publication, CI Verification (`48340533201` passed), Neon PostgreSQL 17 Setup & Password Rotation (`sslmode=verify-full`), Render Free API Deployment, Cloudflare Pages Free Frontend Deployment, Live Chromium Cloud E2E Verification, Worker Shutdown & Test Record Cleanup ✅

## Verified Local & Cloud Test Baseline

- Monorepo unit tests (`npm test`): **889 / 889 passed** (64 test files, including **18 / 18** `@dispatchiq/web` tests)
- PostgreSQL integration tests (`npm run test:integration`): **7 / 7 passed**
- Production Chromium E2E (`scripts/verify-fullstack.mjs` against `https://dispatchiq-4p6.pages.dev` & `https://dispatchiq-api-ewl9.onrender.com` with live local worker on Neon): **Passed** (0 console, page, or 5xx errors)
- Formatting, ESLint (`0` errors), Prisma validation, Vite production build, Docker image builds (`api`, `worker`, `web`, `migrate`), and Docker Compose health + worker execution: **All passed**

## Intentionally Scoped MVP Decisions & Advisories

- Job handlers (`EMAIL`, `WEBHOOK`, `REPORT_GENERATION`) execute **simulated MVP workloads** in PostgreSQL without external SMTP/HTTP/file side effects.
- `npm audit --omit=dev` retains **3 upstream high-severity advisories** on Prisma CLI dependency `effect <=3.22.0`; production `api` and `worker` Docker images prune Prisma CLI modules and have zero runtime exposure.
- Render Free spins down web services after 15 minutes of inactivity (~1 min cold start) and provides no free background workers; queued jobs remain safely persisted in Neon until a worker connects.
