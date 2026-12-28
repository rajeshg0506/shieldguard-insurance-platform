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

## Planned Additions
- Phase 4: Signed synthetic Razorpay webhook & pricing/GST/free-look/claim lifecycle tests.
- Phase 6: Playwright browser E2E and k6/autocannon load tests.
