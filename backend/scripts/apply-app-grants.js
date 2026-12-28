/*
 * Automated post-migration privilege hardening for the limited app DB role (default: sg_app).
 * Executed automatically by the one-shot `migrator` container right after `prisma migrate deploy`.
 * Safe to run repeatedly (idempotent). Never grants DDL or AuditLog UPDATE/DELETE/TRUNCATE.
 */
require("dotenv").config();
const { Client } = require("pg");

const SAFE_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

async function applyAppGrants({ databaseUrl = process.env.DATABASE_URL, appUser = process.env.APP_DB_USER || "sg_app" } = {}) {
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  if (!SAFE_IDENT.test(appUser)) {
    throw new Error(`Unsafe APP_DB_USER identifier: ${appUser}`);
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const roleCheck = await client.query("SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1", [appUser]);
    if (roleCheck.rowCount === 0) {
      return { applied: false, reason: "ROLE_NOT_FOUND", appUser };
    }

    const qUser = `"${appUser}"`;
    await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC;`);
    await client.query(`REVOKE CREATE ON SCHEMA public FROM ${qUser};`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${qUser};`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${qUser};`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${qUser};`);
    // Explicitly strip mutation/truncation rights on append-only AuditLog.
    await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "AuditLog" FROM ${qUser};`);
    await client.query(`GRANT SELECT, INSERT ON TABLE "AuditLog" TO ${qUser};`);
    return { applied: true, appUser };
  } finally {
    await client.end().catch(() => {});
  }
}

if (require.main === module) {
  applyAppGrants()
    .then((res) => {
      console.log(JSON.stringify(res));
    })
    .catch((err) => {
      console.error("apply-app-grants failed:", err.message);
      process.exit(1);
    });
}

module.exports = { applyAppGrants };
