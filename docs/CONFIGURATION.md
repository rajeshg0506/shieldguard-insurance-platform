# Configuration Reference (Review Against Current IRDAI Rules)

> **Not a compliance certification.** Every period, limit, tax rate, and threshold listed below must be reviewed against current IRDAI regulations and applicable GST law before any real-world use.

## Environment Variables (`backend/.env`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Runtime mode (`development`, `test`, `production`) |
| `PORT` | `5000` | HTTP server port |
| `DATABASE_URL` | *(required)* | PostgreSQL connection string |
| `JWT_SECRET` | *(required)* | Signing key; must be >= 32 chars and non-weak outside `test` (recommend 64+ random chars) |
| `JWT_EXPIRES_IN` | `15m` | Access token lifetime |
| `BCRYPT_SALT_ROUNDS` | `12` | bcrypt cost factor; must be >= 12 outside `test` |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed frontend origin(s) |
| `PUBLIC_BASE_URL` | `http://localhost:5173` | Canonical base URL for `sitemap.xml`, `robots.txt`, and `<link rel="canonical">` |
| `ALLOW_INDEXING` | `false` | Keeps demo pages `noindex, nofollow` & `Disallow: /` unless set to `true` |
| `SESSION_COOKIE_SECURE` | `NODE_ENV=production` | Optional override for `Secure` flag on HttpOnly auth cookies |
| `MAX_UPLOAD_SIZE_MB` | `5` | Maximum uploaded file size |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Rate limit window (ms) |
| `RATE_LIMIT_MAX` | `300` | Anonymous general API requests per window per IP |
| `API_AUTH_RATE_LIMIT_MAX` | `1200` | Authenticated general API requests per window per `userId` (prevents shared-IP lockouts) |
| `AUTH_RATE_LIMIT_MAX` | `100` | Shared per-IP ceiling for auth routes per window |
| `AUTH_LOGIN_PAIR_MAX` | `10` | Login attempts per window keyed by `(IP, email)` |
| `MFA_RATE_LIMIT_MAX` | `20` | MFA verify/enroll & password reset requests per window per IP |
| `PUBLIC_QUOTE_RATE_LIMIT_MAX` | `20` | Unauthenticated public quote requests per window per IP |
| `TRUST_PROXY` | `0` | Express `trust proxy` hop count |
| `KYC_HMAC_KEY` | *(required outside `test`)* | Dedicated HMAC-SHA256 key for KYC duplicate detection |
| `DATA_ENCRYPTION_KEY` | *(recommended; set before prod)* | Dedicated 32-byte key for AES-256-GCM encryption (TOTP secrets in 5A; national ID & bank details in 5B) |
| `RAZORPAY_KEY_ID` | *(blank = disabled)* | Razorpay **TEST** key ID (`rzp_test_...`; `rzp_live_` rejected) |
| `RAZORPAY_KEY_SECRET` | *(blank = disabled)* | Razorpay **TEST** key secret |
| `RAZORPAY_WEBHOOK_SECRET` | *(blank = disabled)* | Razorpay webhook signing secret |

## Business Rule Configuration (`SystemConfig` DB Table)
Seeded in PostgreSQL by migrations `20261228130000_phase2_roles_permissions` and `20261228150000_phase4a_workflows`, validated by `CONFIG_RULES` (`type`, `integer`, `min`, `max`, `ttl`), and editable by `ADMIN` via `PATCH /api/admin/config/:key` (audit-logged as `CONFIG_UPDATED`):

| Key | Default | Bounds | Description |
| --- | --- | --- | --- |
| `claims.single_approval_limit_inr` | `50000` | `1000 – 10000000` | Max INR approval by one `CLAIMS_OFFICER` (snapshotted at claim creation) |
| `policy.grace_days_monthly` | `15` | `1 – 90` | Grace days for monthly premium policies |
| `policy.grace_days_other` | `30` | `1 – 180` | Grace days for quarterly/annual premium policies |
| `policy.freelook_days_life_health` | `30` | `0 – 90` | Free-look cancellation window for ACTIVE individual life & health |
| `policy.freelook_start_basis` | `ISSUE_DATE` | `ISSUE_DATE \| START_DATE` | Date free-look window counts from (policy `issuedAt` vs `startDate`) |
| `policy.ncb_step_percent` | `10` | `0 – 50` | No-Claim Bonus step (%) awarded per claim-free non-life renewal |
| `policy.ncb_max_percent` | `50` | `0 – 50` | Maximum cumulative No-Claim Bonus (%) |
| `policy.renewal_window_days_before` | `60` | `1 – 180` | Days before policy end date when renewal becomes available |
| `policy.reminder_days_before_due` | `7` | `1 – 30` | Days before installment due date to queue reminder email |
| `policy.revival_window_days` | `180` | `30 – 1825` | Max days after lapse during which a policy may be revived |
| `quote.expiry_days` | `7` | `1 – 90` | Days before a saved quote expires |
| `payment.order_ttl_minutes` | `30` | `5 – 1440` | Minutes before an unpaid online payment order expires |
| `agent.commission_rate_bps` | `1000` | `0 – 5000` | Agent commission rate (`1000` bps = `10.00%`) |
| `auth.lockout_threshold` | `5` | `3 – 20` | Failed login attempts before temporary lockout |
| `auth.lockout_minutes` | `15` | `1 – 1440` | Lockout duration in minutes |
| `auth.access_token_ttl` | `15m` | `60s – 3600s` | Access token lifetime |
| `auth.refresh_session_days` | `7` | `1 – 90` | Refresh session lifetime in days |
| `gst.health_individual_bps` | `0` | `0 – 2800` | GST for individual Health (0% exempt since 22 Sep 2025) |
| `gst.life_individual_bps` | `0` | `0 – 2800` | GST for individual Life (0% exempt since 22 Sep 2025) |
| `gst.auto_bps` | `1800` | `0 – 2800` | GST for Auto (18.00%) |
| `gst.home_bps` | `1800` | `0 – 2800` | GST for Home (18.00%) |
| `gst.travel_bps` | `1800` | `0 – 2800` | GST for Travel (18.00%) |
| `grievance.sla_hours` | `336` | `1 – 720` | Grievance resolution SLA hours (336h = 14 days IRDAI reference) |
| `privacy.retention_years` | `7` | `1 – 30` | Minimum retention years for financial/policy/audit records (legal review) |
| `privacy.notice_version` | `1.0` | `1 – 20 chars` | Active privacy notice version stored on consent records |
| `document.soft_delete_retention_days` | `90` | `1 – 3650` | Retention days before unheld soft-deleted documents are purged from disk |
| `document.erasure_retention_days` | `7` | `1 – 365` | Shorter retention days before unheld privacy-erasure documents are purged from disk |
| `webhook.unknown_order_retry_minutes` | `15` | `1 – 1440` | Bounded retry window for unknown webhook `order_id` before returning `200 IGNORED_UNKNOWN_ORDER` |
| `policy.cancellation_prorata_refund_enabled` | `false` | `true \| false` | **DEMO-ONLY** pro-rata refund toggle on non-free-look cancellations (routed to `FINANCE` payout) |

> **Pro-Rata Refund Formula (Demo-Only — Legal Review Required):**
> `refundMinorUnits = min(floor(paidMinorUnits × unusedDays / totalDays), paidMinorUnits − priorRefundedMinorUnits)` where `totalDays = max(1, ceil((endDate − startDate) / 86400s))` and `unusedDays = clamp(0, totalDays, ceil((endDate − cancelledAt) / 86400s))`.
> **What this simplified formula ignores:** risk cover already consumed / incurred claims, stamp duty, underwriting/administrative fees, short-period cancellation tables, and GST reversal/credit-note rules. Do **not** enable in production until formally defined by legal/actuarial teams and IRDAI product filings.
