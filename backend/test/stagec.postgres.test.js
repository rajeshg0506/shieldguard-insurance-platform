const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Stage C: MFA brute-force/challenge jti, indexed recovery codes, refresh grace, strict access tokens & session-bound CSRF", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let jwtSecret;
  let staffUser;
  let staffSecret;
  let custUser;
  let adm1;
  let adm2;
  let createSession;
  let computeTotpAtStep;

  async function apiJson(pathname, { method = "GET", headers = {}, body } = {}) {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json, headers: res.headers };
  }

  before(async () => {
    jwtSecret = "stagec-pg-test-secret-at-least-32-chars!";
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.JWT_SECRET = jwtSecret;
    process.env.KYC_HMAC_KEY = "stagec-hmac-test-key-at-least-32-chars!";
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    ({ createSession } = require("../src/services/session.service"));
    ({ computeTotpAtStep } = require("../src/utils/totp"));
    const { encryptSecret } = require("../src/utils/encryption");
    const { generateTotpSecret } = require("../src/utils/totp");
    const bcrypt = require("bcrypt");

    const hash = await bcrypt.hash("StrongSCPass#99!", 4);
    staffSecret = generateTotpSecret(20);
    staffUser = await prisma.user.create({
      data: {
        name: "SC Staff",
        email: "sc-staff@test.local",
        password: hash,
        role: "UNDERWRITER",
        isActive: true,
        totpEnabled: true,
        totpSecretEnc: encryptSecret(staffSecret, "v1"),
        passwordVersion: 1,
      },
    });
    custUser = await prisma.user.create({
      data: {
        name: "SC Cust",
        email: "sc-cust@test.local",
        password: hash,
        role: "CUSTOMER",
        isActive: true,
        passwordVersion: 1,
      },
    });
    adm1 = await prisma.user.create({
      data: { name: "SC Adm1", email: "sc-adm1@test.local", password: hash, role: "ADMIN", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    adm2 = await prisma.user.create({
      data: { name: "SC Adm2", email: "sc-adm2@test.local", password: hash, role: "ADMIN", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });

    const { createApp } = require("../src/app");
    const app = createApp();
    await new Promise((r) => { server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; r(); }); });
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (disconnectPrisma) await disconnectPrisma();
  });

  it("C1: locks account on repeated bad MFA codes across many source IPs and enforces single-use challenge jti", async () => {
    const login = await apiJson("/api/auth/login", {
      method: "POST",
      body: { email: staffUser.email, password: "StrongSCPass#99!" },
    });
    assert.equal(login.status, 200);
    const challengeToken = login.json.data.challengeToken;
    const decoded = jwt.decode(challengeToken);
    assert.ok(decoded.jti, "MFA challenge token must carry a jti");

    // 5 bad attempts from simulated distinct X-Forwarded-For IPs must trigger per-account MFA lockout!
    for (let i = 1; i <= 5; i += 1) {
      const bad = await apiJson("/api/auth/mfa/verify", {
        method: "POST",
        headers: { "X-Forwarded-For": `198.51.100.${i}` },
        body: { challengeToken, code: "000000" },
      });
      assert.equal(bad.status, 401);
    }

    // Now even the REAL TOTP code must be rejected while MFA-locked!
    const validCode = computeTotpAtStep(staffSecret, Math.floor(Date.now() / 1000 / 30));
    const lockedAttempt = await apiJson("/api/auth/mfa/verify", {
      method: "POST",
      headers: { "X-Forwarded-For": "203.0.113.9" },
      body: { challengeToken, code: validCode },
    });
    assert.equal(lockedAttempt.status, 401, "Valid TOTP must be rejected while account is MFA-locked");
  });

  it("C2: stores indexed HMAC prefix on MfaRecoveryCode rows", async () => {
    const mfaService = require("../src/services/mfa.service");
    const out = await mfaService.regenerateRecoveryCodes(staffUser.id);
    assert.equal(out.recoveryCodes.length, 10);
    const rows = await prisma.mfaRecoveryCode.findMany({ where: { userId: staffUser.id } });
    assert.ok(rows.length === 10);
    assert.ok(rows.every((r) => typeof r.codePrefix === "string" && r.codePrefix.length >= 8), "Expected indexed codePrefix on every recovery code");
  });

  it("C3: requires two-ADMIN approval to reset a user's MFA", async () => {
    const s1 = await createSession(adm1, { mfaVerified: true });
    const s2 = await createSession(adm2, { mfaVerified: true });

    const reqRes = await apiJson(`/api/admin/users/${staffUser.id}/mfa-reset/request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${s1.accessToken}` },
      body: { reason: "Staff lost authenticator phone" },
    });
    assert.equal(reqRes.status, 201);

    // Self-approval blocked
    assert.equal(
      (await apiJson(`/api/admin/users/${staffUser.id}/mfa-reset/approve`, {
        method: "POST",
        headers: { Authorization: `Bearer ${s1.accessToken}` },
      })).status,
      403
    );

    // Second ADMIN approves -> MFA disabled
    const appRes = await apiJson(`/api/admin/users/${staffUser.id}/mfa-reset/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${s2.accessToken}` },
    });
    assert.equal(appRes.status, 200);
    const after = await prisma.user.findUnique({ where: { id: staffUser.id } });
    assert.equal(after.totpEnabled, false);
  });

  it("C4: refresh rotation grace window allows simultaneous tab refresh without revoking family, while late replay revokes family", async () => {
    const sess = await createSession(custUser, { mfaVerified: false });
    const reqHeaders = {
      Cookie: `sg_refresh=${sess.refreshToken}; sg_csrf=${sess.csrfToken}`,
      "X-CSRF-Token": sess.csrfToken,
    };

    // First refresh succeeds and rotates
    const r1 = await apiJson("/api/auth/refresh", { method: "POST", headers: reqHeaders });
    assert.equal(r1.status, 200);

    // Immediate second refresh within grace window -> benign 409 REFRESH_RACE_RETRY, family NOT revoked!
    const r2 = await apiJson("/api/auth/refresh", { method: "POST", headers: reqHeaders });
    assert.equal(r2.status, 409, `Expected benign grace retry 409, got ${r2.status}`);
    assert.equal(r2.json.code, "REFRESH_RACE_RETRY");
    const stillActive = await prisma.session.count({ where: { familyId: sess.session.familyId, revokedAt: null } });
    assert.equal(stillActive, 1, "Grace-window concurrent refresh must NOT revoke the family");

    // Backdate revokedAt past grace window -> replay MUST revoke the entire family!
    await prisma.session.update({
      where: { id: sess.session.id },
      data: { revokedAt: new Date(Date.now() - 30_000) },
    });
    const replay = await apiJson("/api/auth/refresh", { method: "POST", headers: reqHeaders });
    assert.equal(replay.status, 401);
    const activeAfterReplay = await prisma.session.count({ where: { familyId: sess.session.familyId, revokedAt: null } });
    assert.equal(activeAfterReplay, 0, "Replay after grace window MUST revoke entire family");
  });

  it("C5: rejects access tokens missing session id (sid) or missing/wrong typ claim", async () => {
    const noSidToken = jwt.sign(
      { sub: String(custUser.id), role: "CUSTOMER", email: custUser.email, pv: 1, typ: "access" },
      jwtSecret,
      { expiresIn: "15m" }
    );
    const noTypToken = jwt.sign(
      { sub: String(custUser.id), role: "CUSTOMER", email: custUser.email, pv: 1, sid: crypto.randomUUID() },
      jwtSecret,
      { expiresIn: "15m" }
    );
    const res1 = await apiJson("/api/policies", { headers: { Authorization: `Bearer ${noSidToken}` } });
    assert.equal(res1.status, 401, "Access token without sid must be rejected");
    const res2 = await apiJson("/api/policies", { headers: { Authorization: `Bearer ${noTypToken}` } });
    assert.equal(res2.status, 401, "Access token without typ='access' must be rejected");
  });

  it("C6: binds CSRF token to Session.csrfTokenHash (rejects forged matching cookie+header pair)", async () => {
    const sess = await createSession(custUser, { mfaVerified: false });
    const forgedCsrf = crypto.randomBytes(32).toString("hex");

    const res = await apiJson("/api/auth/logout", {
      method: "POST",
      headers: {
        Cookie: `sg_access=${sess.accessToken}; sg_csrf=${forgedCsrf}`,
        "X-CSRF-Token": forgedCsrf,
      },
    });
    assert.equal(res.status, 403, "Forged cookie+header CSRF not matching Session.csrfTokenHash must be rejected");
  });
});
