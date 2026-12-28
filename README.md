# ShieldGuard — Insurance Management Platform

Full-stack insurance management platform built with **Node.js, Express 5, Prisma 7, PostgreSQL** (backend) and **React 19 + Vite** (frontend).

## Key Features

- **Authentication & RBAC**: Bcrypt password hashing, JWT authentication with active-account verification, self-registration locked to `CUSTOMER` role (prevents privilege escalation), profile editing, password change, and rate-limited auth routes.
- **Policy Plan Catalog & Quote Calculator**: Configurable `PolicyPlan` catalog (`Health`, `Auto`, `Home`, `Life`, `Travel`) with a deterministic server-side quote estimator factoring coverage, age, deductible, billing cycle, and term length, plus one-click policy issuance for staff.
- **Customer 360 Management**: Full CRUD, search/pagination, agent assignment, CSV export, and linked policies/documents view.
- **Policy Lifecycle**: Issue policies with collision-resistant `POL-*` numbers, auto-expiration sync, atomic renewals (`POST /:id/renew`), cancellations with reason, upcoming-renewal tracking (`?days=30`), PDF Certificate downloads, and CSV export.
- **Claims Processing**: Submission against `ACTIVE` policies with coverage-limit validation, strict state-machine transitions (`PENDING -> UNDER_REVIEW -> APPROVED | REJECTED`), partial approvals, reviewer notes, automatic notifications, PDF Claim Summary downloads, and CSV export.
- **Premium Payments**: Server-calculated pending payment requests (no client-controlled amount or status; `PATCH /api/payments/:id/pay` removed), duplicate-period blocking across `PENDING`/`OVERDUE`/`PAID`, automatic `OVERDUE` status sync, PDF summaries, and CSV export. (Online payments arrive in Phase 4.)
- **Secure Document Vault**: Multipart uploads (PDF, PNG, JPG, JPEG, WEBP, DOC, DOCX; 5 MB default limit) linked to customers, policies, or claims, UUID filenames, authenticated downloads with path-traversal protection, and clean deletion from disk + DB.
- **Notifications & Audit Logs**: Persistent in-app notifications with unread badge counts, plus an immutable admin-only audit trail covering logins, policy changes, claim decisions, payments, and file events.
- **Dashboard & Analytics**: Role-aware KPIs (active policies, total coverage, collected/pending/overdue revenue, loss ratio), 6-month revenue vs. claims chart, status/category breakdowns, upcoming renewals, and overdue payment alerts.

## Reliability & Security Measures

- **Prisma 7 PostgreSQL Driver Adapter**: Configured via `@prisma/adapter-pg` and `pg.Pool` with pool sizing and timeouts.
- **Decimal Financial Precision**: Money fields use PostgreSQL `DECIMAL(12,2)` instead of `DOUBLE PRECISION`.
- **Fail-Fast Env Validation**: `src/config/env.js` validates required environment variables and refuses a `JWT_SECRET` shorter than 32 characters or matching known weak/placeholder values in every environment except `test`.
- **Centralized Error Handling**: Maps `AppError`, `ZodError`, Prisma (`P2002`, `P2025`, `P2003`, etc.), Multer, JWT, and malformed JSON errors to consistent JSON responses with `X-Request-Id`.
- **Security Hardening**: Helmet headers, configurable CORS allowlist, JSON body size cap (`1mb`), general + auth rate limits, CSV formula-injection neutralization, structured log redaction, and graceful `SIGINT`/`SIGTERM` shutdown.
- **Health Probes**: `/api/health/live`, `/api/health/ready` (DB ping + latency), and `/api/health`.
- **Frontend Reliability**: React `ErrorBoundary`, request timeouts via `AbortController`, auto-logout on `401`, inline form validation, and live API readiness indicator.

## Setup & Running Locally

### Prerequisites
- Node.js 20.19+ (tested on Node v24.16.0)
- PostgreSQL 14+

### 1. Backend
```bash
cd backend
npm install
# Copy .env.example to .env and configure DATABASE_URL and JWT_SECRET
npm run prisma:generate
npm run prisma:migrate
# Optional for local development only (refuses to run in NODE_ENV=production):
# Set SEED_DEFAULT_PASSWORD (min 12 characters) in your shell before running:
npm run seed
npm run dev
```

Generate a strong `JWT_SECRET` (64+ random characters):
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Verify `backend/.env` hygiene (prints PASS/FAIL only — never prints secret values):
```bash
cd backend && npm run env:check
```

### Safe Packaging & Secret Hygiene
Never zip the raw project folder directly (it may contain `backend/.env`, `backups/*.dump`, `private_uploads/`, or `node_modules/`).
See [`.zipignore`](.zipignore) and use the clean export script (uses `git archive` after running `secret-scan.js`):
```powershell
.\backend\scripts\export-clean-zip.ps1
```
Always keep the GitHub repository **Private** while any older commit history contains documentation references or test artifacts. After rotating `backend/.env`, completing `scripts/encrypt-customer-pii.js`, and confirming an encrypted backup + restore test on your real database, delete the pre-encryption `.dump` files in `backups/` (note: on SSDs with wear-leveling, standard file deletion does not guarantee physical erasure of old blocks; enable full-disk encryption such as BitLocker on the workstation).

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. Vite proxies `/api` requests to `http://localhost:5000`.

### 3. Tests & Build
```bash
# Backend unit & API integration tests (uses Node built-in node:test)
cd backend && npm test

# Frontend lint & production build
cd frontend && npm run lint && npm run build
```

## API Overview

| Prefix | Highlights |
| --- | --- |
| `/api/health` | `/live`, `/ready`, `/` |
| `/api/auth` | `POST /register`, `POST /login`, `GET /me`, `PATCH /me`, `POST /change-password`, `POST /logout` |
| `/api/plans` | `GET /`, `POST /quote`, `POST /` (Admin), `PATCH /:id` (Admin) |
| `/api/customers` | `GET /`, `GET /unassigned` (Admin), `GET /agents`, `GET /export`, `POST /`, `GET /:id`, `PATCH /:id`, `PATCH /:id/assign-agent` (Admin), `DELETE /:id` (Admin) |
| `/api/policies` | `GET /`, `GET /expiring`, `GET /export`, `POST /` (Admin), `GET /:id`, `GET /:id/certificate`, `PATCH /:id` (Admin, notes only), `POST /:id/renew` (Admin), `POST /:id/cancel` (Admin) |
| `/api/claims` | `GET /`, `GET /export`, `POST /`, `GET /:id`, `GET /:id/summary`, `PATCH /:id/review` (Admin) |
| `/api/payments` | `GET /`, `GET /export`, `POST /` (always `PENDING`, server-priced), `GET /:id`, `GET /:id/receipt` |
| `/api/documents` | `GET /`, `POST /` (multipart `file`), `GET /:id/download`, `DELETE /:id` |
| `/api/dashboard` | `GET /` |
| `/api/notifications` | `GET /`, `PATCH /read-all`, `PATCH /:id/read` |
| `/api/audit-logs` | `GET /` (Admin) |

## Repository Structure

```text
insurance-management-platform/
├── backend/
│   ├── prisma/
│   │   ├── migrations/
│   │   ├── schema.prisma
│   │   └── seed.js
│   ├── src/
│   │   ├── config/        # env, prisma (@prisma/adapter-pg), jwt, database
│   │   ├── controllers/   # Express 5 route handlers
│   │   ├── middleware/    # auth, role, validate, error, upload, rateLimit, requestId
│   │   ├── routes/        # REST routers
│   │   ├── services/      # business logic, transactions, audit, notifications
│   │   ├── utils/         # errors, logger, money, pagination, generators, csv, pdf, access
│   │   ├── validators/    # Zod v4 schemas
│   │   ├── app.js
│   │   └── server.js
│   └── test/              # node:test unit & mocked-Prisma API tests
└── frontend/
    └── src/
        ├── api/           # fetch client with timeout, auth & blob downloads
        ├── components/    # Layout, Icons, UI primitives, SVG Charts
        ├── context/       # AuthContext, ToastContext
        ├── pages/         # Auth, Dashboard, Plans, Policies, Claims, Payments, Documents, Customers, Notifications, AuditLogs, Settings
        └── utils/         # currency/date/status formatters
```
