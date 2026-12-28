# Testing Guide

## Unit & Mocked API Tests
```powershell
cd backend
npm test
```
Uses Node's built-in `node:test`. Runs `test/core.test.js`, `test/api.test.js`, and `test/workflows.test.js`. The real-PostgreSQL test files skip safely unless `TEST_DATABASE_URL` (database name ending in `_test`) is provided.

## Real PostgreSQL Integration Tests
Always point `TEST_DATABASE_URL` at a **separate** `*_test` database (the test files refuse to run against `DATABASE_URL` or any database not ending in `_test`):
- `backend/test/postgres.integration.test.js` (Phase 1 concurrency, unique index, out-of-term period, token revocation, `ON DELETE RESTRICT`, read-only GETs)
- `backend/test/phase2.postgres.test.js` (6-role matrix, invitations, dual approval, two-person offline payment, commission, refund, IDOR)
- `backend/test/phase3.postgres.test.js` (all 6 dashboard endpoints exact field isolation & cross-role `403`, last active `ADMIN` guard, `SystemConfig` bounds & claim limit snapshot, dual-approval restart on amount change, offline payment cross-customer proof doc rejection)
- `backend/test/phase4a.postgres.test.js` (Check #1 proposal approver cannot issue policy, server-side `BigInt` pricing + GST per product type & unknown type fail-closed, expired/cross-customer quote, KYC masking + keyed HMAC absent from DB/logs & duplicate block, nominee 100%/minor-guardian rules, `PremiumSchedule` exact sum, grace→lapse→revival + past-window block, reminder job)
- `backend/test/phase4b.postgres.test.js` (gateway disabled without keys, live key rejected, webhook pre-parser fast reject & atomic rollback on forced mid-settlement failure + retry success, IDOR/future/lapsed guards, outage retry, expired order retry, forged checkout/webhook signatures, wrong currency, tampered amount, parallel double payment, replayed webhook, out-of-order failure, offline unified activation, receipts only for `PAID`, extended reconciliation & dashboard alerts)
- `backend/test/phase4c1.postgres.test.js` (full claim lifecycle `INTIMATED → CLOSED`, document request/fulfill, deductible applied & below-deductible reject, duplicate-claim flag, free-look window & refund via Underwriter→Finance, CIS JSON & PDF with `₹` glyph)
- `backend/test/phase4c2.postgres.test.js` (free-look `ISSUE_DATE` vs `START_DATE` exact boundary-day & non-`ACTIVE` block, NCB claim-free increment vs claim reset renewals in `PENDING_PAYMENT`, non-financial & server-repriced endorsements with maker-checker, grievances with SLA/auto-escalation/resolution, privacy consents/masked export/erasure preserving retained records, public catalog/quote/`sitemap.xml`/`robots.txt`)
- `backend/test/phase5a.postgres.test.js` (pre-5 fixes: `PUBLIC_BASE_URL` sitemap + `noindex`, public quote DB zero-write & 8kb body cap, endorsement coverage floor below claims + negative credit adjustment; Phase 5A: HttpOnly cookies + CSRF double-submit + refresh rotation & reuse detection revoking family + session list/logout-all, mandatory staff TOTP MFA enrollment + replay protection + single-use recovery codes, 12-char breached-password denylist, per-account lockout backoff, single-use email verify & password reset, PostgreSQL-backed shared rate limit store)
- `backend/test/phase5b.postgres.test.js` (5A fixes: identical `401` lockout response, ADMIN/peer-ADMIN unlock, restricted `MFA_ENROLL_ONLY` session returning `403` everywhere else, `Referrer-Policy: no-referrer`, fail-closed limiter returning `503`, CORS `*` startup ban; Phase 5B: upload magic-byte spoofing reject + private storage + `attachment`/`nosniff` + fail-closed malware hook, AES-256-GCM key versioning + migration dry-run/execute + masked outputs + zero-PII audited view, append-only `AuditLog` trigger allowing deactivation, `sanitizeAuditMetadata`, `Idempotency-Key` replay & `409` conflict)
- `backend/test/phase6a.postgres.test.js` (concurrent same-key `Idempotency-Key` atomic claim, `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` on document/PDF/CSV downloads, PostgreSQL advisory locking preventing duplicate concurrent job execution, AES-256-GCM encrypted DB + uploads backup & SHA-256 restore test, production `DATA_ENCRYPTION_KEY` validation & mail templates/safe disabled mode)
- `backend/test/phase6b.postgres.test.js` (connects directly as non-owner `sg_app` role after `applyAppGrants()`: verifies `SELECT`/`INSERT` on `AuditLog` succeed while `UPDATE`/`DELETE` on `AuditLog` fail with SQLSTATE `42501` (`REVOKE`), and `ALTER TABLE`/`DROP TABLE` fail with `42501`; verifies `/api/metrics` returns `401` unauth, `403` `CUSTOMER`, `200` JSON/Prometheus for `ADMIN` and `METRICS_TOKEN`)

```powershell
$env:TEST_DATABASE_URL = "postgresql://USER:PASSWORD@localhost:5433/insurance_management_p3_test"
cd backend
npm run prisma:migrate   # with DATABASE_URL set to the test DB
npm test
```

## Frontend Lint & Build
```powershell
cd frontend
npm run lint
npm run build
```

## Playwright E2E & Automated Accessibility (`axe-core`)
```powershell
npm --prefix e2e install
npm --prefix e2e run test:e2e
```
Runs against a fresh ephemeral PostgreSQL database (`insurance_management_e2e_tmp`) and headless Chrome/Chromium using `playwright-core` + `@axe-core/playwright` (`wcag2a`, `wcag2aa`).
- **E2E Flows (6/6 passed):**
  1. Public pages (`/`, `/products`, `/quote`, `/faq`, `/login`) render the `DEMO` banner and make **zero** `/api/auth/me` requests when no `sg_csrf` session cookie exists.
  2. Staff mandatory TOTP MFA enrollment in the browser UI (`Manual Key` → 6-digit TOTP code → 10 recovery codes → Underwriter dashboard).
  3. Buy policy (`Quote → KYC → Proposal + Nominees → UW approval → different-UW issue in PENDING_PAYMENT → Razorpay TEST order → HMAC-signed raw-body webhook → ACTIVE` verified in UI).
  4. Claim dual approval (`co1 → SECOND_APPROVAL_REQUIRED → co2 → FINANCE payout → CLOSED` verified in UI).
  5. Free-look cancellation (`request → UW approve → FINANCE refund payout → REFUND_PAID` verified in UI).
  6. All 6 role dashboards isolated (API `403` on cross-role dashboard endpoint + UI `403` page on `/admin` for non-admins).
- **Accessibility (`axe-core`, 11 pages audited):** Fixed all **13** initial violations (`5` critical missing `htmlFor`/`id` labels on `/quote`; `8` serious contrast issues via `--brand: #047857`, `--success: #065f46`, `--warn: #b45309`, `--danger: #be123c`, `--info: #1d4ed8`, `--text-muted: #526071`, `.nav-section-label: #94a3b8`) → **0 violations across all 11 audited pages** (`public:/`, `public:/products`, `public:/quote`, `public:/faq`, `public:/login`, and all 6 role dashboards).

## Load Testing (`autocannon` & optional `k6`)
```powershell
npm --prefix e2e run test:load
# Optional k6 script for staging hosts:
# k6 run -e BASE_URL=https://localhost infra/load-test/k6-load-test.js
```
Measured locally on Windows against a fresh ephemeral PostgreSQL 18 database (`insurance_management_load_tmp`, single Node process, `BCRYPT_SALT_ROUNDS=12`, `NODE_ENV=test`):

| Endpoint | Conns | Duration | Total Reqs | Req/s Avg | Avg (ms) | p50 (ms) | p90 (ms) | p97.5 (ms) | p99 (ms) | 2xx / 4xx / 5xx |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST /api/public/quote` | 10 | 5.01s | 4,396 | 879.2 | 10.87 | 10 | 16 | 20 | 25 | 4396 / 0 / 0 |
| `POST /api/auth/login` (`bcrypt` cost 12) | 5 | 5.02s | 52 | 10.4 | 466.14 | 405 | 674 | 768 | 873 | 52 / 0 / 0 |
| `GET /api/dashboard` | 10 | 5.02s | 1,150 | 230.0 | 43.01 | 37 | 61 | 103 | 174 | 1150 / 0 / 0 |
| `GET /api/policies` (10 policies) | 10 | 5.01s | 992 | 198.4 | 49.54 | 43 | 69 | 117 | 165 | 992 / 0 / 0 |

**Observed limits & caveats:**
- `POST /api/auth/login` is intentionally CPU-bound at **~10.4 req/s per Node instance** (`bcrypt` cost 12), which raises brute-force cost while keeping single-login p50 at ~405ms. Scale horizontally behind Nginx for higher concurrent sign-ins.
- In production (`NODE_ENV=production`), PostgreSQL-backed rate limiters enforce strict per-IP caps (`429`) on `/api/public/quote` and `/api/auth/login` (plus per-account lockout backoff). The local `autocannon` run executed with `NODE_ENV=test` to measure raw server/DB capacity without hitting IP caps.
- Post-window teardown logged pool-closed errors only from in-flight keep-alive sockets after the 5s timer ended (`0` errors / timeouts during measurement windows).

## Not Run Locally (Docker Unavailable on This Host)
Because Docker CLI is not installed on this Windows workstation, the following steps were **not** executed locally and are automated in [.github/workflows/ci.yml](file:///f:/insurance-management-platform/.github/workflows/ci.yml) (`docker-compose-smoke` job on `ubuntu-latest`):
- `docker compose --env-file .env.ci config --quiet`
- `docker build --target migrator ./backend`, `--target runtime ./backend`, and `--target runtime ./frontend`
- `docker run --rm shieldguard-backend:ci pg_dump --version` (verifying `postgresql18-client` matches `postgres:18-alpine`)
- Full composed stack startup (`postgres` → `migrator` with automated `apply-app-grants.js` → `backend` → `scheduler` → `frontend` → HTTPS `proxy`) + `/api/health/live`, `/api/health/ready`, `/`, `/api/metrics` (`401` unauth), and `sg_app` `DELETE FROM "AuditLog"` denial smoke checks.
