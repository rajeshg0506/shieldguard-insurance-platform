# Security Architecture & OWASP ASVS Level 2 Checklist

> **Notice:** ShieldGuard is a **DEMO** insurance portal (test payments only). This checklist maps implemented controls against OWASP ASVS Level 2 honestly and is **not** a third-party certification or penetration test report.

## Summary Status
| Area | ASVS Ref | Status | Notes |
| --- | --- | --- | --- |
| Authentication & Passwords | V2.1 | **Done** | bcrypt cost 12 (`>=12` enforced outside `test`), min 12 chars, 72-byte UTF-8 cap, offline common/breached denylist, repetition/email/name checks |
| Credential Stuffing / Brute Force | V2.2 | **Done** | Per-account exponential backoff lockout (cap 24h), identical `401` response & dummy bcrypt compare for unknown/wrong/locked/inactive accounts, owner lockout email notice, ADMIN/peer-ADMIN unlock endpoint, fail-closed PG-backed rate limits on login/reset/MFA |
| Multi-Factor Auth (MFA) | V2.8 | **Done** | Mandatory RFC 6238 TOTP for every non-customer role; restricted `MFA_ENROLL_ONLY` sessions block all non-enrollment routes with `403`; `totpLastStep` replay protection; 10 salted scrypt single-use recovery codes; server-shell break-glass script (zero PII in audit/stdout) |
| Email Verification & Reset | V2.5 | **Done** | SHA-256 hashed single-use expiring tokens; anti-enumeration `202` responses; reset revokes all sessions and clears lockout |
| Sessions & Cookies | V3.2–V3.5 | **Done** | Zero `localStorage` tokens; 15m `sg_access` + rotating `sg_refresh` in `HttpOnly`, `SameSite=Lax`, `Secure` (prod) cookies backed by PostgreSQL `Session` table; reuse detection revokes entire token family; `GET/DELETE /api/auth/sessions`, `logout`, `logout-all` |
| CSRF Protection | V4.2 | **Done** | Double-submit `sg_csrf` cookie + `X-CSRF-Token` verified with `crypto.timingSafeEqual` on all mutating cookie-authenticated requests |
| Access Control & Maker-Checker | V4.1–V4.3 | **Done** | Central default-deny permission matrix across 6 roles (`ADMIN` excluded from daily approvals), strict agent customer scoping, `actor != creator` maker-checker on KYC/proposals/policy issuance/endorsements/dual claim approvals/free-look refunds/offline payments/privacy erasure |
| Input Validation & Mass Assignment | V5.1 | **Done** | Strict Zod v4 schemas rejecting unknown fields on write routes; server-only `BigInt` pricing & GST calculations; `8kb` body cap on public quote |
| Data Protection & Encryption | V6.2–V6.4 | **Done (5B)** | Key-versioned AES-256-GCM (`v1:...`, `AAD=version`) for TOTP secrets, `nationalIdEnc`, and `bankAccountEnc`; masked API/UI/export outputs; audited view endpoint `GET /api/customers/:id/sensitive`; dry-run migration script `scripts/encrypt-customer-pii.js` |
| Audit Logging & Privacy | V7.1–V7.4 | **Done (5B)** | PostgreSQL `BEFORE UPDATE OR DELETE` trigger makes `AuditLog` append-only while remaining compatible with soft deactivation and privacy erasure; `sanitizeAuditMetadata` strips PII/secret keys before write |
| File Upload Security | V12.1–V12.5 | **Done (5B)** | Private storage (`backend/private_uploads/`, outside web root), random UUID filenames, size/count limits, magic-byte content inspection, fail-closed malware-scan hook when `MALWARE_SCAN_ENABLED=true`, `attachment` + `nosniff` downloads |
| HTTP Security Headers & CORS | V14.4–V14.5 | **Done (5B)** | Strict Helmet CSP (`default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), HSTS in production, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow` by default, explicit CORS allowlist refusing startup on `"*"` with credentials |
| Idempotency & Concurrency | V11.1 | **Done** | PostgreSQL row locks (`FOR UPDATE`) on money/coverage/issuance; `Idempotency-Key` middleware on payment & claim creation; atomic webhook event + settlement transaction |
| Dependency Hygiene | V14.2 | **Partial (see below)** | Removed unused `express-validator`. `frontend`: **0 vulnerabilities** (`npm audit fix`). `backend`: **0 critical**; all direct runtime issues fixed (`zod`, `multer`, `body-parser`, `morgan`, `cross-spawn`, `brace-expansion`, `fast-uri`). Remaining: `4 high, 2 moderate` transitive advisories solely inside `prisma@7` CLI (`effect`, `mysql2` — unused on PostgreSQL) and `nodemon` (`minimatch` dev-only); fixing requires breaking `prisma@8` major upgrade |

## Items NOT Done Yet (Planned for Phase 6 / Pre-Production)
- **Containerization, TLS reverse proxy & CI gates:** Dockerfiles, `docker-compose`, Nginx/Caddy HTTPS termination, GitHub Actions pipeline (lint, test, real-PG, audit, secret scan).
- **Playwright E2E & load testing:** End-to-end browser verification and k6/autocannon benchmarks.
- **External mail transport:** `mailer.js` is console-safe in dev; wire SMTP/SES/Resend with SPF/DKIM/DMARC before real users.
- **KMS / HSM secret storage:** Move `JWT_SECRET`, `KYC_HMAC_KEY`, and `DATA_ENCRYPTION_KEYS` out of `.env` into a managed secrets vault.
- **Automated encrypted off-site backups & scheduled restore verification.**
- **Third-party penetration test, legal/DPDP/IRDAI compliance review, and live payment provider onboarding** before real customers or real money.
