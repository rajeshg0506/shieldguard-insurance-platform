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

## Business Rule Configuration (Planned DB Table in Phase 2)
The following configurable settings will move into a database `SystemConfig` table (editable by `ADMIN` with audit logging) in Phase 2 and Phase 4:
- Claim single-officer approval limit (INR)
- Policy grace period days (e.g. monthly vs non-monthly)
- Free-look cancellation window (default 30 days for individual life & health)
- Product-level GST rate (individual life & health: **0%** exempt since 22 September 2025; other products configurable — never defaulted globally to 18%)
- No-claim bonus (NCB) tiers
- Account lockout threshold & backoff duration
- Refresh session lifetime & idle timeout
