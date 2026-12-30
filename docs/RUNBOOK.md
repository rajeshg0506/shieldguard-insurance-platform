# Operations Runbook

## Secret Rotation (Immediate Action Required)
1. **Generate a 64+ character `JWT_SECRET`** (96 hex chars):
   ```powershell
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```
   Set `JWT_SECRET="..."` in `backend/.env`. (All existing JWTs are invalidated immediately.)
2. **Generate a separate `KYC_HMAC_KEY`** (64 hex chars — required outside `test`; never reuse `JWT_SECRET`):
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   Set `KYC_HMAC_KEY="..."` in `backend/.env`. (Changing this key changes duplicate-detection HMAC hashes for future submissions.)
3. **Rotate PostgreSQL password**:
   ```sql
   ALTER USER postgres WITH PASSWORD '<strong-random-password>';
   ```
   Update the password inside `DATABASE_URL` in `backend/.env` (URL-encode special characters).
4. Restart the backend process (`npm run dev` or `npm start`).

## Database Migrations
Always take and verify a backup before applying migrations:
```powershell
pg_dump -h localhost -p 5433 -U postgres -d insurance_management -Fc -f backups/pre_migrate.dump
cd backend
npm run prisma:migrate
```

## Restoring a Backup
Test-restore into a separate empty database first:
```powershell
createdb -h localhost -p 5433 -U postgres insurance_management_restore_check
pg_restore -h localhost -p 5433 -U postgres -d insurance_management_restore_check --no-owner --no-privileges backups/pre_migrate.dump
```

## Scheduled Maintenance Job
GET endpoints do not mutate database status. Run the status sync job on a schedule (e.g., hourly):
```powershell
cd backend
npm run job:status-sync
```
This single job runner (`src/jobs/runner.js`) executes **all five** advisory-locked maintenance tasks:
1. Marks expired `ACTIVE` policies as `EXPIRED` (`syncExpiredPolicies`).
2. Marks overdue pending payments as `OVERDUE` (`syncOverduePayments`).
3. Advances `PremiumSchedule` rows (`UPCOMING → DUE → GRACE → LAPSED`), lapses unpaid policies past grace, and queues email/in-app premium reminders (`syncPremiumSchedules`, `sendPremiumReminders`).
4. Automatically escalates `OPEN`/`IN_PROGRESS` grievance tickets past their SLA deadline (`escalateOverdueGrievances`).
5. Runs daily reconciliation (`runDailyReconciliation`) and purges soft-deleted documents past `document.soft_delete_retention_days` (default `90`) while keeping any file with `legalHold = true` (`purgeSoftDeletedDocuments`).

## Single Default Branch (`main`) Cleanup
If both `main` and `master` exist on GitHub:
1. Verify **Settings → Branches** on GitHub shows **`main`** as the default branch.
2. Delete the redundant remote `master` branch in GitHub UI (**Branches** → trash icon next to `master`) or from the shell: `git push origin --delete master`.
3. Locally switch to `main`: `git fetch origin; git checkout -B main origin/main; git branch -d master`.
4. After deleting `master`, update `.github/workflows/ci.yml` to list only `branches: [main]`.

Linux/Docker cron equivalent (hourly):
```cron
0 * * * * cd /app/backend && npm run job:status-sync >> /var/log/shieldguard-status-sync.log 2>&1
```

## `DATA_ENCRYPTION_KEY` Backup, Loss Impact & Rotation
- **Separate Backup:** Store `DATA_ENCRYPTION_KEY` (and versioned `DATA_ENCRYPTION_KEYS`) in a dedicated secrets manager, HSM, or offline encrypted vault — **never** inside the PostgreSQL backup dump or git repository.
- **If Lost:** AES-256-GCM ciphertexts (`User.totpSecretEnc`, `Customer.nationalIdEnc`, `Customer.bankAccountEnc`) become **permanently unreadable**. Recovery requires:
  - Running `scripts/break-glass-admin-mfa.js` for the last active admin (and disabling/re-enrolling MFA for affected staff).
  - Re-collecting customer national ID and bank details cleanly.
- **Key Rotation (zero-downtime):**
  1. Generate a new 32-byte key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
  2. Set `DATA_ENCRYPTION_KEYS="v2:<new-hex>,v1:<old-hex>"` and `DATA_ENCRYPTION_ACTIVE_VERSION="v2"` in the environment.
  3. Take and verify a database backup first (`pg_dump`).
  4. Dry-run: `node scripts/encrypt-customer-pii.js --dry-run`
  5. Execute: `node scripts/encrypt-customer-pii.js --backup-file ../backups/pre_rotate.dump`
  6. Confirm zero rows remain on `v1`, then remove `v1` from `DATA_ENCRYPTION_KEYS` after one backup retention cycle.
  - **Rollback note:** Keep `v1` inside `DATA_ENCRYPTION_KEYS` until all rows migrate; if aborted early, restore from `--backup-file`.

## Rate Limit Failure Policy
- **Fail CLOSED (`503 RATE_LIMIT_UNAVAILABLE`):** `/api/auth/login`, `/api/auth/forgot-password`, `/api/auth/reset-password`, `/api/auth/mfa/verify`, `/api/auth/mfa/enroll/start`, `/api/auth/mfa/enroll/confirm`. If PostgreSQL rate limit storage is unreachable, authentication/reset/MFA endpoints refuse traffic rather than allowing unlimited brute-force attempts.
- **Fail OPEN (logged, service continues):** general `/api/*` reads, `/api/public/quote`, `/api/webhooks/razorpay` (which still verify HMAC signature and idempotency event ID), and authenticated write limiters (still protected by auth, permissions, Zod, and transactions).

## Break-Glass Procedure (Locked-Out Last Admin MFA)
If the **only active `ADMIN`** loses both their authenticator device and all 10 single-use recovery codes:
1. Gain authorized direct interactive **server shell (TTY)** access (never expose over HTTP).
2. Run the CLI break-glass script with `CONFIRM_BREAK_GLASS=YES`:
   ```powershell
   cd backend
   $env:CONFIRM_BREAK_GLASS = "YES"
   node scripts/break-glass-admin-mfa.js <admin-email>
   ```
3. The script disables TOTP (`totpEnabled = false`), clears recovery codes, bumps `passwordVersion`, revokes every active `Session`, appends `ADMIN_BREAK_GLASS_MFA_RESET` to `AuditLog` **with zero PII**, and prints only `User #<id>` (no email, secret, or token).
4. Immediately sign in from the admin browser — the app forces fresh TOTP enrollment and issues 10 new recovery codes before allowing access to any protected endpoint.
5. Rotate the admin password afterwards and notify the security owner of the incident.

## First-Admin Bootstrap & Unenrolled Staff Grace Policy (Stage C)
- **First-admin bootstrap:** Provision the initial `ADMIN` account directly via a controlled server shell (`scripts/create-test-users.js` for non-production only, or a one-off operator script reading a random password from the environment). Immediately sign in, enroll TOTP MFA (generating 10 single-use recovery codes stored offline), and then create a **second** `ADMIN` via invitation so two-person controls (`temp-password`, `mfa-reset`, `unlock`) always have a peer approver.
- **Unenrolled staff grace period:** `auth.mfa_enroll_grace_days` (default `7`, configurable in `SystemConfig`) enforces a deadline for any pre-existing unenrolled staff account; once expired, password sign-in is blocked (`MFA_ENROLLMENT_EXPIRED`) until two `ADMIN`s reset MFA (`POST /api/admin/users/:id/mfa-reset/request` + `approve`).
- **Refresh rotation grace window:** `auth.refresh_grace_seconds` (default `10`, configurable `0..60`) prevents concurrent browser tab refreshes from revoking an entire session family; replays after the grace window still trigger `SESSION_REUSE_DETECTED`.

### Windows Task Scheduler Setup
Create an hourly task running `npm run job:status-sync` under a dedicated non-admin service account:
```powershell
schtasks /Create /TN "ShieldGuard-StatusSync" /SC HOURLY /TR "cmd.exe /c cd /d F:\insurance-management-platform\backend && npm run job:status-sync >> F:\insurance-management-platform\backend\logs\status-sync.log 2>&1" /RL LIMITED /F
```
GUI steps (alternative):
1. Open **Task Scheduler** → **Create Task...**
2. Name: `ShieldGuard-StatusSync`, select **Run whether user is logged on or not** (do not store weak credentials; use a least-privilege account).
3. **Triggers** → **New...** → **Daily**, check **Repeat task every: 1 hour**, **for a duration of: Indefinitely**.
4. **Actions** → **New...** → Program: `node.exe`, Arguments: `src/jobs/statusSync.js`, Start in: `F:\insurance-management-platform\backend`.
5. **Settings** → check **Do not start a new instance** if already running.
6. Verify once by clicking **Run** and checking **Last Run Result** = `0x0`.

## Plaintext PII Removal Procedure (After Encryption Migration)
1. Rotate `backend/.env` (`JWT_SECRET`, `KYC_HMAC_KEY`, `DATA_ENCRYPTION_KEY`, DB password).
2. Run dry-run: `cd backend && node scripts/encrypt-customer-pii.js --dry-run`
3. Execute with verified backup: `node scripts/encrypt-customer-pii.js --backup-file ../backups/pre_phase5b.dump`
4. Verify zero plaintext rows remain: `SELECT count(*) FROM "Customer" WHERE "nationalId" IS NOT NULL;` → must return `0`.
5. Only **after** verifying step 4, apply the separate drop migration using [drop-plaintext-national-id.sql](file:///f:/insurance-management-platform/backend/scripts/drop-plaintext-national-id.sql).
6. **Old backup dumps to review & securely delete once verified** (taken prior to Phase 5B encryption):
   - `backups/insurance_management_pre_phase1.dump`
   - `backups/insurance_management_pre_step0.dump`
   - `backups/insurance_management_pre_phase2.dump`
   - `backups/insurance_management_pre_phase3.dump`
   - `backups/insurance_management_pre_phase4a.dump`
   - `backups/insurance_management_pre_phase4b.dump`
   - `backups/insurance_management_pre_phase4c1.dump`
   - `backups/pre_phase4c2.dump`
   - `backups/pre_phase5a.dump`
   - `backups/pre_phase5b.dump`

## Encrypted Scheduled Backups, Restore Testing, RPO & RTO
- **Backup command** (encrypts DB dump + `private_uploads/` with `BACKUP_ENCRYPTION_KEY`, writes SHA-256 manifest, prunes older than `BACKUP_RETENTION_DAYS=14`):
  ```powershell
  cd backend
  $env:BACKUP_ENCRYPTION_KEY = "<separate-64-hex-key>"
  node scripts/backup-encrypted.js --out-dir ../backups/encrypted
  ```
- **Restore verification command** (checks SHA-256, decrypts, restores DB into an empty temp DB, checks table/user/upload counts, cleans up):
  ```powershell
  node scripts/restore-test.js ../backups/encrypted/manifest-<timestamp>.json
  ```
- **Target RPO:** `1 hour` (when scheduled hourly; `24 hours` with daily cron).
- **Target RTO:** `30 minutes` (deploy fresh container + run `restore-test.js` / restore dump + mount `private_uploads`).
- **Keep `BACKUP_ENCRYPTION_KEY` separate from `DATA_ENCRYPTION_KEY` and PostgreSQL dumps.**

## Docker Compose Deployment (Staging / Production-Like)
1. Provision TLS certificate (`tls.crt`, `tls.key`) into `infra/nginx/certs/` (or set `TLS_CERTS_DIR`).
2. Supply environment variables via an untracked `.env` next to `docker-compose.yml` (`POSTGRES_SUPERUSER_PASSWORD`, `MIGRATION_DB_PASSWORD`, `APP_DB_PASSWORD`, `PUBLIC_BASE_URL`, `CORS_ORIGIN`, `JWT_SECRET`, `KYC_HMAC_KEY`, `DATA_ENCRYPTION_KEY`).
3. Start stack: `docker compose up --build -d`
   - `postgres` initializes `sg_migrator` (owner) and `sg_app` (non-owner, non-superuser, no `CREATEDB`/`CREATEROLE`).
   - `migrator` (one-shot, **only** image with Prisma CLI) runs `prisma migrate deploy` AND automatically executes `scripts/apply-app-grants.js` (plus guarded migration `20261228210000_revoke_auditlog_app_role`) to revoke `CREATE` on `public` and `UPDATE, DELETE, TRUNCATE` on `"AuditLog"` from `sg_app`.
   - `backend` (`USER node`, no dev deps, no Prisma CLI) starts with `TRUST_PROXY=1`, `SESSION_COOKIE_SECURE=true`, persistent `private_uploads` volume, HTTP timeouts (`requestTimeout=30s`), and graceful shutdown. Verify `pg_dump --version` in the built runtime image matches PostgreSQL 18 on your Docker host.
   - `scheduler` runs `src/jobs/runner.js --loop` with PostgreSQL advisory locking (`pg_try_advisory_lock`) covering expired policies, overdue payments, schedules/reminders, grievance SLA escalation, and daily reconciliation.
   - `proxy` terminates HTTPS (TLS 1.2/1.3) with gzip compression and forwards `X-Forwarded-Proto`/`X-Forwarded-For`.

## Mail Adapter Configuration
- `MAIL_PROVIDER=disabled` (default safe mode; never logs tokens or raw email).
- `MAIL_PROVIDER=http` enables HTML+text transactional delivery via provider REST API (`MAIL_API_URL`, `MAIL_API_KEY`, `MAIL_FROM`) with 8s timeout and 2 attempts.

## Health Probes & Metrics
- Liveness: `GET /api/health/live`
- Readiness (pings PostgreSQL): `GET /api/health/ready`
- Metrics: `GET /api/metrics` (JSON default; `?format=prometheus` or `Accept: text/plain` for Prometheus exposition format). Protected by `Authorization: Bearer <METRICS_TOKEN>` (timing-safe match) or authenticated `ADMIN` (`audit:read`).
  Tracks: `sg_http_requests_total`, `sg_http_errors_4xx_total`, `sg_http_errors_5xx_total`, `sg_http_request_duration_ms` (`p50`/`p95`/`p99`), `sg_payment_failures_total`, `sg_job_failures_total`.

### Recommended Alert Rules (Prometheus / Alertmanager)
| Alert Name | Condition | Window | Severity | Response |
| --- | --- | --- | --- | --- |
| High 5xx Error Rate | `rate(sg_http_errors_5xx_total[5m]) / rate(sg_http_requests_total[5m]) > 0.02` | `5m` | Critical | Inspect structured logs by `requestId`, check DB readiness & recent deploy |
| Elevated API Latency | `sg_http_request_duration_ms{quantile="0.95"} > 1000` | `10m` | Warning | Inspect slow PG queries (`pg_stat_activity`), connection pool saturation, login CPU (bcrypt cost 12) |
| Payment Failure Spike | `increase(sg_payment_failures_total[15m]) >= 5` | `15m` | Critical | Check Razorpay gateway status, webhook secret mismatch, or replay/forgery probe |
| Scheduled Job Failure | `increase(sg_job_failures_total[1h]) >= 1` | `1h` | Warning | Check `scheduler` container logs, DB advisory lock state, and mail provider status |
| Service Unready | `/api/health/ready` returns non-200 | `2m` | Critical | Check PostgreSQL container/disk/credentials; restart service only after root cause |
| Lockout / 401 Spike | Sudden spike in `401` or `ACCOUNT_LOCKED` audit events | `10m` | Warning | Inspect client IP distribution; confirm fail-closed PG rate limiter is active |
