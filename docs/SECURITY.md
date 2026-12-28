# Security & OWASP ASVS Level 2 Checklist

Status legend: **Done** | **Partial** | **Planned (Phase X)**

| Area | Control | Status | Notes |
| --- | --- | --- | --- |
| Auth & Passwords | bcrypt default cost 12, enforce >= 12 outside test | **Done (Step 0)** | `backend/src/config/env.js` |
| Auth & Passwords | 72-byte UTF-8 password cap | **Done (Step 0)** | `auth.validator.js`, `auth.service.js`, `customer.service.js` |
| Auth & Passwords | Min 12 chars + breached-password check | Planned (Phase 5) | Currently min 8 chars + letter & number |
| Auth & Enumeration | Dummy bcrypt compare on unknown email, generic login error | **Done (Step 0)** | Unknown/wrong/deactivated all return `401 Invalid email or password` |
| Auth & Enumeration | Anti-enumeration registration (`202` generic response) | **Done (Step 0)** | No email-existence oracle on `POST /api/auth/register` |
| Sessions | `passwordVersion` revocation on password change, logout, deactivation, role change | **Done (Phase 1 / 2 / 3)** | `utils/session.js`; legacy unversioned tokens rejected |
| Sessions | 15m access token default (`JWT_EXPIRES_IN=15m`) | **Done (Step 0)** | Still in `localStorage` until Phase 5 cookie migration |
| Sessions | Rotating refresh cookie (HttpOnly/Secure/SameSite), Session table, CSRF | Planned (Phase 5) |  |
| Secrets | Reject `JWT_SECRET < 32` or weak/placeholder outside `test` | **Done (Step 0)** | Verified against `backend/.env` |
| MFA | Mandatory TOTP + recovery codes for staff roles | Planned (Phase 5) |  |
| Lockout / Rate Limit | IP rate limits on API & auth routes | **Partial** | In-memory; PG-backed shared store + per-account lockout in Phase 5 |
| Authorization | Agent scoped strictly to assigned customers | **Done (Phase 1)** | Verified on real PostgreSQL |
| Authorization | Central 6-role matrix + maker-checker (`actor != creator`) | **Done (Phase 2)** | `backend/src/auth/permissions.js`; ADMIN excluded from daily approvals |
| Authorization | Last active ADMIN protected from deactivation & demotion | **Done (Phase 3)** | Row-locked `FOR UPDATE` check in `admin.service.js` |
| Authorization | Staff invitations (SHA-256 single-use expiring token, never logged, mail adapter) | **Done (Phase 2 / 3)** | Atomic claim; `mailer.js` masks emails & never logs raw token |
| Authorization | Dual claim approval above snapshotted limit; restart if 2nd approver edits amount | **Done (Phase 2 / 3)** | `approvalLimitSnapshot`, `firstApprovedAmount`, `secondApprovedAmount` |
| Authorization | Two-person FINANCE offline payment verification with same-customer proof doc | **Done (Phase 2 / 3)** | Mandatory ref & same-customer proof doc; recorder != verifier |
| Authorization | Isolated role dashboard APIs & React 403 guards | **Done (Phase 3)** | Exact key sets verified on real PostgreSQL; cross-role returns `403` |
| Configuration | Typed min/max/TTL validation + audit logging on `SystemConfig` | **Done (Phase 3)** | `CONFIG_RULES` in `config.service.js` |
| Authorization | Proposal approver != Policy issuer (different UNDERWRITER) | **Done (Phase 4A)** | `Policy.proposalId`, `assertNotSelfApproval` on both creator and reviewer |
| Authorization | KYC maker-checker (`actor != submittedById`), masked ID + keyed HMAC | **Done (Phase 4A / 4B)** | Full number discarded immediately; duplicate PAN/ID blocked via `documentNumberHmac` |
| Data Integrity | Policy starts `PENDING_PAYMENT`, activates only on verified payment | **Done (Phase 4A / 4B)** | Unified `settleVerifiedSchedulePayment` for Razorpay & two-person offline |
| Payments | `PaymentAttempt` tied to `PremiumSchedule`, one open attempt (`openScheduleId UNIQUE`) | **Done (Phase 4B)** | Failed/expired attempts release slot; partial/tampered/wrong-currency rejected |
| Payments | Razorpay TEST raw-body HMAC webhook + `timingSafeEqual` + atomic event-ID tx | **Done (Phase 4B)** | Dedicated webhook rate limit + pre-parser header check; `WebhookEvent` inserted inside settlement tx so mid-way failures roll back cleanly |
| Payments | Receipts only for `PAID` + extended daily reconciliation alerts | **Done (Phase 4B)** | Checks missing ref, `RECEIPT_WITHOUT_PAID_SOURCE`, and `PAID_ATTEMPT_POLICY_NOT_ACTIVE` |
| Secrets | Dedicated `KYC_HMAC_KEY` required (32+ chars, non-weak) outside `test` | **Done (Phase 4B)** | Server refuses to boot without separate `KYC_HMAC_KEY` |
| Claims | Full lifecycle (`INTIMATED → CLOSED`), deductible, duplicate flag, doc requests | **Done (Phase 4C-1)** | Exact `BigInt` deductible math; `ClaimStatusHistory` turnaround trail |
| Cancellations | Free-look cancellation with Underwriter review & Finance refund payout | **Done (Phase 4C-1)** | Refund derived strictly from verified `PAID` receipts; maker-checker enforced |
| Documents | Customer Information Sheet JSON & PDF with embedded `₹` font glyph | **Done (Phase 4C-1)** | Falls back to `"INR "` when no `U+20B9` TTF font is available |
| Data Integrity | Server-priced `PENDING` payments, no `/pay`, DB unique `(policyId, billingPeriod)` | **Done (Phase 1)** | Verified under parallel load on real PostgreSQL |
| Data Integrity | Fail-closed row lock helper (`lockPolicyRow`) | **Done (Step 0)** | Throws outside `test` if `$queryRaw` missing |
| Data Integrity | Flat `$transaction` bodies with post-commit hydration (no `pg@9` concurrent client query warning) | **Done (Phase 3)** | `policy`, `customer`, `proposal`, `claim`, `payment`, `config` services |
| Data Retention | `ON DELETE RESTRICT` on financial/document FKs, soft deactivation | **Done (Step 0)** | Migration `20261228120000_step0_restrict_deletes` |
| Input Validation | `.strict()` on auth, policy, claim, payment, admin, proposal writes | **Partial** | Complete all remaining write schemas in Phase 5 |
| Uploads | MIME/ext allowlist, UUID names, traversal check | **Partial** | Magic bytes, malware hook, private storage outside `src/`, count limits in Phase 5 |
| Encryption | AES-256-GCM for national ID & bank details + masking | Planned (Phase 5) |  |
| Headers / CORS | Helmet, body limit `1mb`, explicit CORS check | **Partial** | Strict CSP, HSTS, reject `*` with credentials in Phase 5 |
| Audit Log | Structured logging with secret redaction, DB audit rows | **Partial** | Append-only DB trigger & sensitive-view logging in Phase 5 |
| CSV Safety | Formula-injection neutralization | **Done (Phase 1)** | `utils/csv.js` |

## Required Manual Secret Rotation
- Rotate the weak PostgreSQL password and 31-character `JWT_SECRET` in `backend/.env`.
- Never commit `.env`, `backups/`, or `src/uploads/`.
