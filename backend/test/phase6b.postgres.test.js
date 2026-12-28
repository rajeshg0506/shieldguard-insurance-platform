const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Client } = require("pg");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Phase 6B + Pre-6B sg_app least privilege & metrics tests", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let adminToken;
  let custToken;
  let createdRole = false;
  const appPassword = crypto.randomBytes(18).toString("hex");
  const metricsToken = crypto.randomBytes(24).toString("hex");

  before(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.JWT_SECRET = "phase6b-pg-test-secret-at-least-32-chars!";
    process.env.KYC_HMAC_KEY = "phase6b-hmac-test-key-at-least-32-chars!";
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.METRICS_TOKEN = metricsToken;
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    const { issueAccessToken } = require("../src/utils/session");
    const bcrypt = require("bcrypt");
    const { createApp } = require("../src/app");

    const passHash = await bcrypt.hash("Strong6BPass#99!", 4);
    const admin = await prisma.user.create({
      data: { name: "P6B Admin", email: "p6b-admin@test.local", password: passHash, role: "ADMIN", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    const cust = await prisma.user.create({
      data: { name: "P6B Cust", email: "p6b-cust@test.local", password: passHash, role: "CUSTOMER", isActive: true, passwordVersion: 1 },
    });
    adminToken = await issueSessionToken(prisma, admin, { mfa: true });
    custToken = await issueSessionToken(prisma, cust);

    // Ensure AuditLog has at least one row to test UPDATE/DELETE denial against.
    await prisma.auditLog.create({
      data: { action: "P6B_SEED", entityType: "Test", metadata: { ok: true } },
    });

    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (disconnectPrisma) await disconnectPrisma();

    // Clean up temporary sg_app grants/role if created solely by this test.
    if (createdRole) {
      const adminClient = new Client({ connectionString: TEST_DB_URL });
      await adminClient.connect();
      try {
        await adminClient.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM "sg_app";`).catch(() => {});
        await adminClient.query(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM "sg_app";`).catch(() => {});
        await adminClient.query(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM "sg_app";`).catch(() => {});
        const dbName = new URL(TEST_DB_URL).pathname.replace(/^\//, "");
        await adminClient.query(`REVOKE ALL PRIVILEGES ON DATABASE "${dbName}" FROM "sg_app";`).catch(() => {});
        await adminClient.query(`DROP ROLE IF EXISTS "sg_app";`).catch(() => {});
      } finally {
        await adminClient.end().catch(() => {});
      }
    }
  });

  it("connects as sg_app and fails to UPDATE/DELETE AuditLog or ALTER/DROP tables", async () => {
    const adminClient = new Client({ connectionString: TEST_DB_URL });
    await adminClient.connect();
    try {
      const exists = await adminClient.query("SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'sg_app'");
      if (exists.rowCount === 0) {
        await adminClient.query(
          `CREATE ROLE "sg_app" LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;`
        );
        createdRole = true;
      } else {
        // Test uses an isolated role password only when we created it; avoid mutating pre-existing cluster roles.
        return;
      }
    } finally {
      await adminClient.end();
    }

    const { applyAppGrants } = require("../scripts/apply-app-grants");
    const grantRes = await applyAppGrants({ databaseUrl: TEST_DB_URL, appUser: "sg_app" });
    assert.equal(grantRes.applied, true);

    const appUrl = new URL(TEST_DB_URL);
    appUrl.username = "sg_app";
    appUrl.password = appPassword;

    const sgApp = new Client({ connectionString: appUrl.toString() });
    await sgApp.connect();
    try {
      // Allowed: SELECT & INSERT on AuditLog
      const sel = await sgApp.query('SELECT id FROM "AuditLog" LIMIT 1');
      assert.equal(sel.rowCount, 1);
      const rowId = sel.rows[0].id;
      const ins = await sgApp.query(
        'INSERT INTO "AuditLog" (action, "entityType", metadata) VALUES ($1, $2, $3) RETURNING id',
        ["SG_APP_INSERT_OK", "Test", JSON.stringify({ ok: true })]
      );
      assert.equal(ins.rowCount, 1);

      // Denied by REVOKE (SQLSTATE 42501 insufficient_privilege), even BEFORE the trigger!
      await assert.rejects(
        () => sgApp.query('UPDATE "AuditLog" SET action = $1 WHERE id = $2', ["TAMPERED", rowId]),
        (err) => err.code === "42501"
      );
      await assert.rejects(
        () => sgApp.query('DELETE FROM "AuditLog" WHERE id = $1', [rowId]),
        (err) => err.code === "42501"
      );

      // Denied DDL: non-owner cannot ALTER or DROP tables
      await assert.rejects(
        () => sgApp.query('ALTER TABLE "Policy" ADD COLUMN sneaky_col TEXT'),
        (err) => err.code === "42501"
      );
      await assert.rejects(
        () => sgApp.query('DROP TABLE "Claim"'),
        (err) => err.code === "42501"
      );
    } finally {
      await sgApp.end();
    }
  });

  it("protects /api/metrics and exposes JSON and Prometheus counters for ADMIN and METRICS_TOKEN", async () => {
    const { recordPaymentFailure, recordJobFailure } = require("../src/utils/metrics");
    recordPaymentFailure();
    recordJobFailure();

    // Unauthenticated -> 401
    const unauth = await fetch(`${baseUrl}/api/metrics`);
    assert.equal(unauth.status, 401);

    // Non-admin CUSTOMER -> 403
    const asCust = await fetch(`${baseUrl}/api/metrics`, {
      headers: { Authorization: `Bearer ${custToken}` },
    });
    assert.equal(asCust.status, 403);

    // ADMIN JSON snapshot -> 200
    const asAdmin = await fetch(`${baseUrl}/api/metrics`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(asAdmin.status, 200);
    const body = (await asAdmin.json()).data;
    assert.ok(body.requestsTotal >= 1);
    assert.ok(body.paymentFailuresTotal >= 1);
    assert.ok(body.jobFailuresTotal >= 1);
    assert.ok(typeof body.latencyMs.p95 === "number");

    // Prometheus text format via METRICS_TOKEN -> 200
    const prom = await fetch(`${baseUrl}/api/metrics?format=prometheus`, {
      headers: { Authorization: `Bearer ${metricsToken}` },
    });
    assert.equal(prom.status, 200);
    const text = await prom.text();
    assert.match(text, /sg_http_requests_total/);
    assert.match(text, /sg_payment_failures_total/);
    assert.match(text, /sg_job_failures_total/);
  });
});
