# Architecture — ShieldGuard Insurance Platform (Demo)

> This is a **demo insurance platform**, not a live insurer. Payment gateway integration will use Razorpay **TEST** mode only (Phase 4).

## Stack
- **Backend**: Node.js (v24.16.0), Express 5 (CommonJS), Prisma 7.9.0 (`@prisma/adapter-pg` + `pg.Pool`), PostgreSQL 18, Zod v4, PDFKit, Multer, bcrypt.
- **Frontend**: React 19 + Vite 8.

## Layering (`backend/src/`)
- `config/`: fail-fast env validation (`env.js`), Prisma 7 driver-adapter proxy (`prisma.js`), JWT config (`jwt.js`), DB health (`database.js`).
- `middleware/`: `requestId`, `rateLimit`, `auth`, `role`, `validate` (Zod v4), `upload`, `error`.
- `routes/` → `controllers/` → `services/` → Prisma transactions.
- `utils/`: `session.js` (`passwordVersion` token issue/verify/bump), `lock.js` (fail-closed `FOR UPDATE` row locking outside tests), `money.js` (exact `BigInt` minor units), `access.js`, `csv.js`, `pdf.js`, `logger.js`, `errors.js`, `pagination.js`, `generators.js`.
- `jobs/`: `statusSync.js` (standalone overdue/expiry sync so GET endpoints never mutate the database).

## Data Retention & Referential Integrity
As of Step 0 (`20261228120000_step0_restrict_deletes`), foreign keys on `Customer.user`, `Policy.customer`, `Claim.policy`, `PremiumPayment.policy`, and `Document.customer` use `ON DELETE RESTRICT`. Customers are **deactivated** (with `passwordVersion` bumped), never hard-deleted. `AuditLog.actor` uses `ON DELETE SET NULL`.

## Planned Phase Roadmap
- **Phase 2**: 6 roles (`CUSTOMER`, `AGENT`, `UNDERWRITER`, `CLAIMS_OFFICER`, `FINANCE`, `ADMIN`), staff invitations, central permission matrix, maker-checker, configuration table.
- **Phase 3**: Separate role-scoped dashboard APIs & React pages + real 403 view.
- **Phase 4**: Quote → Proposal → KYC → Underwriting → Razorpay TEST payment → Policy issuance, `PremiumSchedule`, free-look, CIS, full claim lifecycle, INR formatting, public demo pages.
- **Phase 5**: HttpOnly refresh cookies + `Session` table, CSRF, TOTP MFA, lockout, shared PG rate limit, magic-byte upload scan, AES-256-GCM field encryption, append-only `AuditLog` trigger.
- **Phase 6**: Docker, reverse proxy, CI, Playwright E2E, load tests.
