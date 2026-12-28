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
