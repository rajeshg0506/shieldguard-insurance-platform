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
3. Restart the backend process (`npm run dev` or `npm start`).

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
This single job runs **all four** scheduled maintenance tasks:
1. Marks expired `ACTIVE` policies as `EXPIRED` (`syncExpiredPolicies`).
2. Marks overdue pending payments as `OVERDUE` (`syncOverduePayments`).
3. Advances `PremiumSchedule` rows (`UPCOMING → DUE → GRACE → LAPSED`), lapses unpaid policies past grace, and queues email/in-app premium reminders (`syncPremiumSchedules`, `sendPremiumReminders`).
4. Automatically escalates `OPEN`/`IN_PROGRESS` grievance tickets past their SLA deadline (`escalateOverdueGrievances`).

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

## Health Probes
- Liveness: `GET /api/health/live`
- Readiness (pings PostgreSQL): `GET /api/health/ready`
