# Operations Runbook

## Secret Rotation (Immediate Action Required)
1. **Generate a 64+ character `JWT_SECRET`** (96 hex chars):
   ```powershell
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```
   Set `JWT_SECRET="..."` in `backend/.env`. (All existing JWTs are invalidated immediately.)
2. **Rotate PostgreSQL password**:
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

## Health Probes
- Liveness: `GET /api/health/live`
- Readiness (pings PostgreSQL): `GET /api/health/ready`
