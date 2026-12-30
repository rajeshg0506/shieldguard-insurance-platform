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

  it("Follow-up #1: 409 REFRESH_RACE_RETRY does NOT emit Set-Cookie clearing auth cookies", async () => {
    const sess = await createSession(custUser, { mfaVerified: false });
    const reqHeaders = {
      Cookie: `sg_refresh=${sess.refreshToken}; sg_csrf=${sess.csrfToken}`,
      "X-CSRF-Token": sess.csrfToken,
    };
    assert.equal((await apiJson("/api/auth/refresh", { method: "POST", headers: reqHeaders })).status, 200);
    const race = await apiJson("/api/auth/refresh", { method: "POST", headers: reqHeaders });
    assert.equal(race.status, 409);
    assert.equal(race.json.code, "REFRESH_RACE_RETRY");
    const cleared = (race.headers.getSetCookie ? race.headers.getSetCookie() : []).join(" ");
    assert.equal(/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(cleared), false, "REFRESH_RACE_RETRY must NOT clear cookies");
  });

  it("Follow-up #2: MFA grace period allows ONLY enroll-only session, and blocks login completely after expiry", async () => {
    const bcrypt = require("bcrypt");
    const hash = await bcrypt.hash("StrongGracePass#99!", 4);
    const graceStaff = await prisma.user.create({
      data: {
        name: "Grace Staff",
        email: "sc-grace@test.local",
        password: hash,
        role: "UNDERWRITER",
        isActive: true,
        totpEnabled: false,
        mfaGraceExpiresAt: new Date(Date.now() + 3 * 86400_000),
        passwordVersion: 1,
      },
    });

    // During grace -> restricted MFA_ENROLL_ONLY session (403 on normal routes)
    const during = await apiJson("/api/auth/login", {
      method: "POST",
      body: { email: graceStaff.email, password: "StrongGracePass#99!" },
    });
    assert.equal(during.status, 200);
    assert.equal(during.json.data.mfaEnrollmentRequired, true);
    const duringCookie = (during.headers.getSetCookie ? during.headers.getSetCookie() : []).map((c) => c.split(";")[0]).join("; ");
    const blocked = await apiJson("/api/policies", { headers: { Cookie: duringCookie } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, "MFA_ENROLLMENT_REQUIRED");

    // After grace expires -> login blocked completely until two-ADMIN MFA reset
    await prisma.user.update({
      where: { id: graceStaff.id },
      data: { mfaGraceExpiresAt: new Date(Date.now() - 86400_000) },
    });
    const expired = await apiJson("/api/auth/login", {
      method: "POST",
      body: { email: graceStaff.email, password: "StrongGracePass#99!" },
    });
    assert.equal(expired.status, 401);
    assert.equal(expired.json.code, "MFA_ENROLLMENT_EXPIRED");
  });

  it("Follow-up #3: invitation acceptance enrolls TOTP MFA atomically and returns 10 recovery codes once", async () => {
    const adminService = require("../src/services/admin.service");
    const inv = await adminService.createInvitation(adm1, {
      email: "sc-invited-uw@test.local",
      name: "Invited UW",
      role: "UNDERWRITER",
      expiresInHours: 24,
    });
    const mfaStart = await apiJson("/api/auth/accept-invitation/mfa-start", {
      method: "POST",
      body: { token: inv.inviteToken },
    });
    assert.equal(mfaStart.status, 200);
    assert.ok(mfaStart.json.data.secret);

    // Wrong code -> rejected, invite NOT consumed, no session issued
    const badAcc = await apiJson("/api/auth/accept-invitation", {
      method: "POST",
      body: { token: inv.inviteToken, password: "InvitedStrong#2026!", totpCode: "000000" },
    });
    assert.equal(badAcc.status, 400);

    // Valid code -> user created with totpEnabled=true + 10 recovery codes once
    const goodCode = computeTotpAtStep(mfaStart.json.data.secret, Math.floor(Date.now() / 1000 / 30));
    const okAcc = await apiJson("/api/auth/accept-invitation", {
      method: "POST",
      body: { token: inv.inviteToken, password: "InvitedStrong#2026!", totpCode: goodCode },
    });
    assert.equal(okAcc.status, 201);
    assert.equal(okAcc.json.data.user.totpEnabled, true);
    assert.equal(okAcc.json.data.user.recoveryCodes.length, 10);
  });

  it("Follow-up #4: temporary password expires after 24 hours", async () => {
    const s1 = await createSession(adm1, { mfaVerified: true });
    const s2 = await createSession(adm2, { mfaVerified: true });
    const reqRes = await apiJson(`/api/admin/users/${custUser.id}/temp-password/request`, {
      method: "POST",
      headers: { Authorization: `Bearer ${s1.accessToken}` },
      body: { reason: "Customer recovery" },
    });
    assert.equal(reqRes.status, 201);
    const appRes = await apiJson(`/api/admin/users/${custUser.id}/temp-password/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${s2.accessToken}` },
    });
    assert.equal(appRes.status, 200);
    assert.equal(appRes.json.data.temporaryPassword, undefined);
    const claimRes = await apiJson(`/api/admin/users/${custUser.id}/temp-password/claim`, {
      method: "POST",
      headers: { Authorization: `Bearer ${s1.accessToken}` },
    });
    assert.equal(claimRes.status, 200);
    const tempPw = claimRes.json.data.temporaryPassword;
    assert.ok(claimRes.json.data.expiresAt);

    // Backdate expiry past 24h -> login rejected
    await prisma.user.update({
      where: { id: custUser.id },
      data: { tempPasswordExpiresAt: new Date(Date.now() - 60_000) },
    });
    const expLogin = await apiJson("/api/auth/login", {
      method: "POST",
      body: { email: custUser.email, password: tempPw },
    });
    assert.equal(expLogin.status, 401);
  });

  it("Follow-up #5: password re-login does NOT reset MFA failure counter, ADMIN unlock clears it & alerts appear on Admin dashboard", async () => {
    const bcrypt = require("bcrypt");
    const { generateTotpSecret } = require("../src/utils/totp");
    const { encryptSecret } = require("../src/utils/encryption");
    const hash = await bcrypt.hash("StrongMfaCnt#99!", 4);
    const sec = generateTotpSecret(20);
    const target = await prisma.user.create({
      data: {
        name: "MFA Counter User",
        email: "sc-mfacnt@test.local",
        password: hash,
        role: "FINANCE",
        isActive: true,
        totpEnabled: true,
        totpSecretEnc: encryptSecret(sec, "v1"),
        passwordVersion: 1,
      },
    });

    const login1 = await apiJson("/api/auth/login", { method: "POST", body: { email: target.email, password: "StrongMfaCnt#99!" } });
    for (let i = 0; i < 3; i += 1) {
      await apiJson("/api/auth/mfa/verify", {
        method: "POST",
        body: { challengeToken: login1.json.data.challengeToken, code: "000000" },
      });
    }
    // Re-login with valid password -> mfaFailedAttempts MUST remain 3!
    const login2 = await apiJson("/api/auth/login", { method: "POST", body: { email: target.email, password: "StrongMfaCnt#99!" } });
    assert.equal(login2.status, 200);
    const mid = await prisma.user.findUnique({ where: { id: target.id } });
    assert.equal(mid.mfaFailedAttempts, 3, "Password login must NOT reset mfaFailedAttempts");

    // 2 more failures -> MFA lockout (threshold 5)
    for (let i = 0; i < 2; i += 1) {
      await apiJson("/api/auth/mfa/verify", {
        method: "POST",
        body: { challengeToken: login2.json.data.challengeToken, code: "000000" },
      });
    }
    const locked = await prisma.user.findUnique({ where: { id: target.id } });
    assert.ok(locked.mfaLockoutUntil && locked.mfaLockoutUntil > new Date());

    // Admin dashboard securityAlerts must surface MFA_ACCOUNT_LOCKED
    const sAdm = await createSession(adm1, { mfaVerified: true });
    const dash = await apiJson("/api/dashboard/admin", { headers: { Authorization: `Bearer ${sAdm.accessToken}` } });
    assert.equal(dash.status, 200);
    assert.ok(dash.json.data.securityAlerts.some((a) => a.action === "MFA_ACCOUNT_LOCKED"));

    // ADMIN unlock clears MFA lockout too
    const unl = await apiJson(`/api/admin/users/${target.id}/unlock`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sAdm.accessToken}` },
    });
    assert.equal(unl.status, 200);
    const afterUnl = await prisma.user.findUnique({ where: { id: target.id } });
    assert.equal(afterUnl.mfaFailedAttempts, 0);
    assert.equal(afterUnl.mfaLockoutUntil, null);
  });
});
