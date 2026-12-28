# Architecture — ShieldGuard Insurance Platform (Demo)

> This is a **demo insurance platform**, not a live insurer. Payment gateway integration will use Razorpay **TEST** mode only (Phase 4).

## Stack
- **Backend**: Node.js (v24.16.0), Express 5 (CommonJS), Prisma 7.9.0 (`@prisma/adapter-pg` + `pg.Pool`), PostgreSQL 18, Zod v4, PDFKit, Multer, bcrypt.
- **Frontend**: React 19 + Vite 8 (INR formatting via `en-IN`, role-specific dashboards and sidebar menus).

## Layering (`backend/src/`)
- `auth/permissions.js`: central default-deny 6-role permission matrix (`CUSTOMER`, `AGENT`, `UNDERWRITER`, `CLAIMS_OFFICER`, `FINANCE`, `ADMIN`), `requirePermission`, and `assertNotSelfApproval`.
- `config/`: fail-fast env validation (`env.js`), Prisma 7 driver-adapter proxy (`prisma.js`), JWT config (`jwt.js`), DB health (`database.js`).
- `middleware/`: `requestId`, `rateLimit`, `auth`, `role`, `validate` (Zod v4), `upload`, `error`.
- `routes/` → `controllers/` → `services/` → flat Prisma transactions (post-commit relation hydration avoids concurrent queries on a single `pg.Client` inside Prisma 7 `PgTransaction`).
- `utils/`: `session.js` (`passwordVersion` token issue/verify/bump), `lock.js` (fail-closed `FOR UPDATE` row locking outside tests), `money.js` (exact `BigInt` minor units), `mailer.js` (pluggable mail adapter that masks emails and never logs raw invitation tokens), `access.js`, `csv.js`, `pdf.js`, `logger.js`, `errors.js`, `pagination.js`, `generators.js`.
- `jobs/`: `statusSync.js` (standalone overdue/expiry sync so GET endpoints never mutate the database).

## Role Dashboards (`GET /api/dashboard/*`)
- `/api/dashboard` dispatches strictly by caller role; each role has a dedicated endpoint returning only its own field schema (cross-role calls return HTTP `403`):
  - `CUSTOMER` → `GET /api/dashboard/customer` (`CustomerDashboard.jsx`)
  - `AGENT` → `GET /api/dashboard/agent` (`AgentDashboard.jsx`)
  - `UNDERWRITER` → `GET /api/dashboard/underwriter` (`UnderwriterDashboard.jsx`)
  - `CLAIMS_OFFICER` → `GET /api/dashboard/claims-officer` (`ClaimsOfficerDashboard.jsx`)
  - `FINANCE` → `GET /api/dashboard/finance` (`FinanceDashboard.jsx`)
  - `ADMIN` → `GET /api/dashboard/admin` (`AdminDashboard.jsx`)

## Policy Issuance & Dual Approval Controls (Phase 2, 3 & 4A)
- **Proposal → Policy separation (Check #1)**: `Policy.proposalId` links every newly issued policy to its approved `Proposal`. `POST /api/policies` and `POST /api/proposals/:id/issue-policy` both lock the `Proposal` row `FOR UPDATE`, verify `APPROVED` + `KYC VERIFIED`, and block **both** `proposal.createdById` and `proposal.reviewedById` from issuing the policy (`SELF_APPROVAL_BLOCKED`). A **different `UNDERWRITER`** must issue the policy; `ADMIN` and `AGENT` cannot issue, renew, revive, cancel, or edit policies.
- **Never `ACTIVE` before payment**: Policies issued from approved proposals start in **`PENDING_PAYMENT`** (Phase 4B verified Razorpay/offline payment will transition `PENDING_PAYMENT → ACTIVE`).
- **Server-side pricing & GST (`pricing.service.js`)**: Exact `BigInt` minor-unit math with catalog add-ons and per-product GST config keys (Health/Life default `0%` exempt since 22 Sep 2025; unknown product types fail closed).
- **`PremiumSchedule` & reminders (`schedule.service.js`)**: Exact paisa split (remainder on final installment), `UPCOMING → DUE → GRACE → LAPSED` synced by `jobs/statusSync.js`, `revive` moves `LAPSED → PENDING_PAYMENT` within `policy.revival_window_days`, and reminders route through `utils/mailer.js` with masked emails.
- **After-commit hydration guarantee**: Across `policy`, `customer`, `proposal`, `claim`, `payment`, `config`, `pricing`, and `kyc` services, all money math, row locking, ownership checks, state transitions, and maker-checker assertions finish *inside* `prisma.$transaction(...)`; post-commit `findUnique({ include })` calls are used strictly for display serialization.
- **Claim approval limit snapshot**: `Claim.approvalLimitSnapshot` is captured at claim creation so changes to `claims.single_approval_limit_inr` only apply to newly created claims.
- **Dual claim approval amounts**: `Claim.firstApprovedAmount` and `Claim.secondApprovedAmount` are persisted. If the second officer changes the amount, two-person approval restarts (`CLAIM_APPROVAL_RESTARTED`) with that officer as `firstApprover`.
- **Last active ADMIN protection**: `assertNotLastActiveAdmin` locks active `ADMIN` rows `FOR UPDATE` and refuses deactivating or demoting the final active `ADMIN`.

## Data Retention & Referential Integrity
As of Step 0 (`20261228120000_step0_restrict_deletes`), foreign keys on `Customer.user`, `Policy.customer`, `Claim.policy`, `PremiumPayment.policy`, and `Document.customer` use `ON DELETE RESTRICT`. Customers are **deactivated** (with `passwordVersion` bumped), never hard-deleted. `AuditLog.actor` uses `ON DELETE SET NULL`.

## Planned Phase Roadmap
- **Phase 4**: Quote → Proposal → KYC → Underwriting → Razorpay TEST payment → Policy issuance, `PremiumSchedule`, free-look, CIS, full claim lifecycle, PDF INR glyph, public demo pages.
- **Phase 5**: HttpOnly refresh cookies + `Session` table, CSRF, TOTP MFA, lockout, shared PG rate limit, magic-byte upload scan, AES-256-GCM field encryption, append-only `AuditLog` trigger.
- **Phase 6**: Docker, reverse proxy, CI, Playwright E2E, load tests.
