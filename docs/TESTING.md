# Testing Guide

## Unit & Mocked API Tests
```powershell
cd backend
npm test
```
Uses Node's built-in `node:test`. Runs `test/core.test.js`, `test/api.test.js`, `test/workflows.test.js`, `test/stagea.test.js`, and `test/accessControl.test.js` (E2 role-by-permission segregation matrix + E3 router `requirePermission` scan). Latest local run: **`39/39` passed** (`0` failed). The 15 real-PostgreSQL test files skip safely unless `TEST_DATABASE_URL` (database name ending in `_test`) is provided.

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
- `backend/test/stageb.postgres.test.js` (schedule-only payments, settlement reuse, late capture & `CAPTURED_NOT_SETTLED` mismatch maker-checker, retryable unknown `order_id`, cumulative `PaymentRefund` cap, commission reversal, `VOID` cleanup & legacy demo password scripts, `mustResetPassword` + 2-ADMIN temp password, triple-race settlement, UW fraud cancel inside free-look)
- `backend/test/stagec.postgres.test.js` (per-account MFA lockout across IPs + single-use `jti` challenge, indexed HMAC recovery code prefixes, 2-ADMIN MFA reset, 10s refresh grace window + non-clearing `409 REFRESH_RACE_RETRY` + late replay revocation, strict `sid`/`typ` access token, session-bound `csrfTokenHash`, MFA grace period enroll-only vs post-expiry block, invite TOTP enrollment, 24h temp password expiry, password re-login preserving MFA counter + Admin alerts)
- `backend/test/staged.postgres.test.js` (document delete blocks for `Claim`/`KycRecord`/`ClaimDocumentRequest`/offline payment proof, soft delete retaining file on disk + hidden from list/download + `DOCUMENT_SOFT_DELETED` audit, ownership enforcement & zero `storedName`/`filePath` leak)
- `backend/test/stagee.postgres.test.js` (`document.soft_delete_retention_days` purge job respecting `legalHold`, ADMIN-only audited soft-deleted retrieval, privacy erasure retaining statutory docs & soft-deleting personal `OTHER` docs with zero PII, policy cancellation outside free-look & cover/premium/term `PolicyChangeRequest` maker-checker)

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

## Playwright E2E, 2-Tab Refresh Race & Automated Accessibility (`axe-core`)
```powershell
node e2e/run-e2e.js
node e2e/run-refresh-race.js
```
Re-run on **`2026-12-30`** (after updating `e2e/run-e2e.js` to back API tokens with real `Session` rows for Stage C5) against fresh ephemeral PostgreSQL databases and headless Chrome (`playwright-core` + `@axe-core/playwright`, `wcag2a`, `wcag2aa`):
- **E2E Flows (`6/6` passed):**
  1. Public pages render `DEMO` label, zero `/api/auth/me` `401` noise without session cookie, and `axe-core` audited.
  2. Staff mandatory TOTP MFA enrollment UI → 10 recovery codes → Underwriter dashboard.
  3. Buy policy (`Quote → KYC → Proposal + Nominees → UW approval → different-UW issue → Razorpay TEST order → signed raw-body webhook → ACTIVE` verified in UI).
  4. Claim dual approval → Finance payout → `CLOSED` verified in UI.
  5. Free-look cancellation → UW approval → Finance refund payout → `REFUND_PAID` verified in UI.
  6. All 6 role dashboards isolated (API `403` on cross-role dashboard + UI `403` page + `axe-core` audited).
- **2-Tab Concurrent Refresh Race (`e2e/run-refresh-race.js`, passed):**
  - Two tabs in one browser context refreshing simultaneously returned **`[200, 409]`** and **both tabs stayed signed in** (`GET /api/auth/me` returned `200` on both).
  - Replaying the old rotated refresh token after the 10s grace window returned `401` and **revoked the entire session family** (`remaining = 0`).
- **Accessibility (`axe-core`, `11/11` pages audited):** **`0` violations across all 11 pages** (`public:/`, `public:/products`, `public:/quote`, `public:/faq`, `public:/login`, and all 6 role dashboards).

## Load Testing (`autocannon` & optional `k6`)
```powershell
npm --prefix e2e run test:load
# Optional k6 script for staging hosts:
# k6 run -e BASE_URL=https://localhost infra/load-test/k6-load-test.js
```

### Run A: Raw Server/DB Capacity (`NODE_ENV=test`, rate limits OFF, `BCRYPT_SALT_ROUNDS=12`, Phase 6B baseline)
| Endpoint | Conns | Duration | Total Reqs | Req/s Avg | Avg (ms) | p50 (ms) | p90 (ms) | p97.5 (ms) | p99 (ms) | 2xx / 4xx / 5xx |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST /api/public/quote` | 10 | 5.01s | 4,396 | 879.2 | 10.87 | 10 | 16 | 20 | 25 | 4396 / 0 / 0 |
| `POST /api/auth/login` (`bcrypt` cost 12) | 5 | 5.02s | 52 | 10.4 | 466.14 | 405 | 674 | 768 | 873 | 52 / 0 / 0 |
| `GET /api/dashboard` | 10 | 5.02s | 1,150 | 230.0 | 43.01 | 37 | 61 | 103 | 174 | 1150 / 0 / 0 |
| `GET /api/policies` (10 policies) | 10 | 5.01s | 992 | 198.4 | 49.54 | 43 | 69 | 117 | 165 | 992 / 0 / 0 |

### Run B: Stage I5 Rewritten Load Test (`NODE_ENV=development`, PG-backed limiters ON, 5 real sessions, `BCRYPT_SALT_ROUNDS=12`, `2026-12-31`)
*(Note: single local Node process + temporary PostgreSQL 18 DB; Docker composed stack was NOT run because Docker is not installed on this workstation.)*

#### Phase 1 — Staging Capacity Profile (raised rate-limit ceilings; measures real capacity)
| Endpoint | Conns | Duration | Total Reqs | Req/s Avg | Avg (ms) | p50 (ms) | p90 (ms) | p97.5 (ms) | p99 (ms) | 2xx / 429 / 5xx | Error % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST /api/public/quote` | 10 | 5.03s | 3,457 | 691.4 | 14.00 | 12 | 19 | 29 | 38 | 3,457 / 0 / 0 | 0% |
| `GET /api/dashboard` (5 sessions) | 10 | 5.01s | 1,024 | 204.8 | 48.18 | 44 | 69 | 84 | 95 | 1,024 / 0 / 0 | 0% |
| `GET /api/policies` (5 sessions) | 10 | 5.01s | 866 | 173.2 | 57.12 | 46 | 97 | 163 | 205 | 866 / 0 / 0 | 0% |
| `POST /api/auth/login` (5 accounts, bcrypt 12) | 5 | 5.02s | 60 | 12.0 | 408.79 | 358 | 603 | 633 | 668 | 60 / 0 / 0 | 0% |

#### Phase 2 — Default Rate-Limit Behavior (production default ceilings; measures limiter enforcement, NOT capacity)
| Endpoint | Conns | Duration | Total Reqs | Req/s Avg | p50 (ms) | p99 (ms) | 2xx / 429 / 5xx | Error % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `POST /api/public/quote` (20/15m) | 5 | 2.00s | 3,053 | 1,526.5 | 2 | 8 | 20 / 3,033 / 0 | 0% |
| `POST /api/auth/login` flood (pair 10/15m, IP 100/15m) | 5 | 2.00s | 1,699 | 849.5 | 3 | 11 | 10 / 1,689 / 0 | 0% |

**Observed limits & findings:**
- **Shared office IP isolation:** `user1StatusAfter11Attempts = 429`, **`user2StatusSameIp = 200`** (one noisy account does not block other users behind the same office/school/mobile IP).
- **Login throughput limit:** CPU-bound at **~12.0 req/s per Node instance** (`bcrypt` cost 12, `p50 = 358ms` across 5 distinct accounts in Phase 1).
- **`ERR_ERL_DOUBLE_COUNT` warnings:** **`0`** (fixed by removing the duplicate `createApiLimiter()` from `public.routes.js` and skipping dedicated-limiter routes inside the global `api` limiter).

## GitHub Actions CI & Not Run Locally
- **GitHub Actions run `52732305383` (`main`, `719a57e`):**
  - Passed on `ubuntu-latest` + PostgreSQL 18: install, secret scan, runtime `npm audit`, frontend lint & build, Prisma generate, mocked unit tests, zero-drift `prisma migrate diff`.
  - Failed: `Run all real-PostgreSQL integration & security suites` (raw logs returned HTTP `403` without auth). Root cause found in `.github/workflows/ci.yml`: `TEST_DATABASE_URL` and `DATABASE_URL` were set to the exact same URL, which `postgres.integration.test.js` and `phase2.postgres.test.js` explicitly refuse. Fixed locally (not pushed yet pending repo privacy confirmation).
  - Skipped: `Install Playwright & run 2-tab refresh race test` and `Docker Build, Compose Config & Composed Smoke Test`.
- **Not run locally (Docker Desktop is NOT installed on this Windows host):**
  - `docker compose --env-file .env.ci config --quiet`
  - `docker build --target migrator ./backend`, `--target runtime ./backend`, `--target runtime ./frontend`
  - `docker run --rm shieldguard-backend:ci pg_dump --version`
  - Composed HTTPS stack startup (`postgres` → `migrator` w/ `apply-app-grants.js` → `backend` → `scheduler` → `frontend` → `proxy`) and smoke probes (`/api/health/live`, `/api/health/ready`, `/`, `/api/metrics`, `sg_app` `DELETE` denial).
