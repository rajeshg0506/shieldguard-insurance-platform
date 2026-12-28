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
| `MAX_UPLOAD_SIZE_MB` | `5` | Maximum uploaded file size |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Rate limit window (ms) |
| `RATE_LIMIT_MAX` | `300` | General API requests per window per IP |
| `AUTH_RATE_LIMIT_MAX` | `20` | Auth requests per window per IP |
| `TRUST_PROXY` | `0` | Express `trust proxy` hop count |

## Business Rule Configuration (`SystemConfig` DB Table — Phase 2)
Seeded in PostgreSQL by migration `20261228130000_phase2_roles_permissions` and editable by `ADMIN` via `PATCH /api/admin/config/:key` (audit-logged as `CONFIG_UPDATED`):

| Key | Default | Description |
| --- | --- | --- |
| `claims.single_approval_limit_inr` | `50000` | Max INR approval by one `CLAIMS_OFFICER` before a second officer is required |
| `policy.grace_days_monthly` | `15` | Grace days for monthly premium policies |
| `policy.grace_days_other` | `30` | Grace days for quarterly/annual premium policies |
| `policy.freelook_days_life_health` | `30` | Free-look cancellation window for individual life & health |
| `agent.commission_rate_bps` | `1000` | Agent commission rate (`1000` bps = `10.00%`) |
| `auth.lockout_threshold` | `5` | Failed login attempts before temporary lockout |
| `auth.lockout_minutes` | `15` | Lockout duration in minutes |
| `auth.access_token_ttl` | `15m` | Access token lifetime |
| `auth.refresh_session_days` | `7` | Refresh session lifetime in days |
| `gst.health_individual_bps` | `0` | GST for individual Health (0% exempt since 22 Sep 2025) |
| `gst.life_individual_bps` | `0` | GST for individual Life (0% exempt since 22 Sep 2025) |
| `gst.auto_bps` | `1800` | GST for Auto (18.00%) |
| `gst.home_bps` | `1800` | GST for Home (18.00%) |
| `gst.travel_bps` | `1800` | GST for Travel (18.00%) |
