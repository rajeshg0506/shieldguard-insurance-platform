const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { issueSessionToken } = require("./helpers/testSession");

const TEST_DB_URL = process.env.TEST_DATABASE_URL || "";
const shouldRun = /_test(\?|$)/i.test(TEST_DB_URL);

describe(
  "Stage G: atomic MFA/login failure counters, mandatory invite MFA, invite rate-limit/expiry & requester-only temp password",
  { skip: !shouldRun },
  () => {
    let app;
    let prisma;
    let server;
    let baseUrl;
    let admin1;
    let admin2;
    let mfaUser;
    let pwRaceUser;
    let custTarget;
    let admin1Tok;
    let admin2Tok;
    let mfaSecret;
    const sharedPass = "StageGStrong#2026!";

    async function api(urlPath, { method = "GET", token, body, ip } = {}) {
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (ip) headers["X-Forwarded-For"] = ip;
      const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, json };
    }

    before(async () => {
      process.env.DATABASE_URL = TEST_DB_URL;
      process.env.NODE_ENV = "test";
      process.env.TRUST_PROXY = "1";
      process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
      process.env.KYC_HMAC_KEY = crypto.randomBytes(32).toString("hex");
      process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
      process.env.BCRYPT_SALT_ROUNDS = "4";
      process.env.MAIL_PROVIDER = "disabled";

      require("../src/config/env").resetEnvCache();
      prisma = require("../src/config/prisma");
      app = require("../src/app");
      const { generateTotpSecret } = require("../src/utils/totp");
      const { encryptSecret } = require("../src/utils/encryption");

      const pwHash = await bcrypt.hash(sharedPass, 4);
      mfaSecret = generateTotpSecret(20);

      admin1 = await prisma.user.create({
        data: { name: "SG Admin1", email: "sg-admin1@test.local", password: pwHash, role: "ADMIN", totpEnabled: true, isActive: true },
      });
      admin2 = await prisma.user.create({
        data: { name: "SG Admin2", email: "sg-admin2@test.local", password: pwHash, role: "ADMIN", totpEnabled: true, isActive: true },
      });
      mfaUser = await prisma.user.create({
        data: {
          name: "SG MFA Staff",
          email: "sg-mfa@test.local",
          password: pwHash,
          role: "UNDERWRITER",
          totpEnabled: true,
          totpSecretEnc: encryptSecret(mfaSecret, "v1"),
          totpEnabledAt: new Date(),
          isActive: true,
        },
      });
      pwRaceUser = await prisma.user.create({
        data: { name: "SG PW Race", email: "sg-pwrace@test.local", password: pwHash, role: "CUSTOMER", isActive: true },
      });
      custTarget = await prisma.user.create({
        data: { name: "SG Cust Target", email: "sg-target@test.local", password: pwHash, role: "CUSTOMER", isActive: true },
      });

      admin1Tok = await issueSessionToken(prisma, admin1, { mfa: true });
      admin2Tok = await issueSessionToken(prisma, admin2, { mfa: true });

      server = app.listen(0, "127.0.0.1");
      await new Promise((r) => server.once("listening", r));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((r) => server.close(r));
      if (prisma) await prisma.$disconnect();
    });

    it("G1: 100 parallel wrong MFA guesses across different IPs evaluate at most threshold (5) codes", async () => {
      // Login once to get a real MFA challenge token with jti
      const loginRes = await api("/api/auth/login", {
        method: "POST",
        body: { email: mfaUser.email, password: sharedPass },
      });
      assert.equal(loginRes.status, 200);
      assert.equal(loginRes.json.data.mfaRequired, true);
      const challengeToken = loginRes.json.data.challengeToken;

      const beforeAudits = await prisma.auditLog.count({
        where: { entityId: mfaUser.id, action: { in: ["MFA_VERIFY_FAILED", "MFA_ACCOUNT_LOCKED"] } },
      });

      // Fire 100 parallel wrong guesses from 100 distinct IP addresses
      const guesses = Array.from({ length: 100 }, (_, i) =>
        api("/api/auth/mfa/verify", {
          method: "POST",
          ip: `203.0.113.${(i % 250) + 1}`,
          body: { challengeToken, code: String(100000 + i) },
        })
      );
      const responses = await Promise.all(guesses);
      assert.ok(responses.every((r) => r.status === 401));

      const afterAudits = await prisma.auditLog.count({
        where: { entityId: mfaUser.id, action: { in: ["MFA_VERIFY_FAILED", "MFA_ACCOUNT_LOCKED"] } },
      });
      const evaluated = afterAudits - beforeAudits;
      const freshUser = await prisma.user.findUnique({ where: { id: mfaUser.id } });
      assert.ok(
        evaluated <= 5,
        `At most 5 MFA codes may be evaluated per threshold window, but ${evaluated} were evaluated`
      );
      assert.equal(freshUser.mfaFailedAttempts, 5, "mfaFailedAttempts must stop cleanly at threshold (5)");
      assert.ok(freshUser.mfaLockoutUntil && new Date(freshUser.mfaLockoutUntil) > new Date(), "Account must be MFA-locked");
    });

    it("G1: 30 parallel wrong password guesses evaluate at most threshold (5) attempts", async () => {
      const beforeAudits = await prisma.auditLog.count({
        where: { entityId: pwRaceUser.id, action: { in: ["AUTH_LOGIN_FAILED", "AUTH_ACCOUNT_LOCKED"] } },
      });
      const guesses = Array.from({ length: 30 }, (_, i) =>
        api("/api/auth/login", {
          method: "POST",
          ip: `198.51.100.${i + 1}`,
          body: { email: pwRaceUser.email, password: `WrongPass#${i}99!` },
        })
      );
      const responses = await Promise.all(guesses);
      assert.ok(responses.every((r) => r.status === 401));

      const afterAudits = await prisma.auditLog.count({
        where: { entityId: pwRaceUser.id, action: { in: ["AUTH_LOGIN_FAILED", "AUTH_ACCOUNT_LOCKED"] } },
      });
      const evaluated = afterAudits - beforeAudits;
      const fresh = await prisma.user.findUnique({ where: { id: pwRaceUser.id } });
      assert.ok(
        evaluated <= 5,
        `At most 5 password guesses may be evaluated before lockout, but ${evaluated} were evaluated`
      );
      assert.equal(fresh.failedLoginAttempts, 5);
      assert.ok(fresh.lockoutUntil && new Date(fresh.lockoutUntil) > new Date());
    });

    it("G2: staff invitation CANNOT be accepted without valid TOTP code and consumes nothing", async () => {
      const inv = await api("/api/admin/invitations", {
        method: "POST",
        token: admin1Tok,
        body: { email: "sg-invite-nomfa@test.local", name: "No MFA Staff", role: "CLAIMS_OFFICER" },
      });
      assert.equal(inv.status, 201, JSON.stringify(inv.json));
      const rawToken = inv.json.data.inviteToken;
      const inviteId = inv.json.data.invitation.id;

      const noCode = await api("/api/auth/accept-invitation", {
        method: "POST",
        body: { token: rawToken, password: "InviteStrongPass#2026!" },
      });
      assert.equal(noCode.status, 400, `Expected 400 when staff omits TOTP code, got ${noCode.status}`);
      assert.equal(noCode.json.code, "MFA_CODE_REQUIRED");

      // Invitation must remain unconsumed and no user created
      const dbInv = await prisma.staffInvitation.findUnique({ where: { id: inviteId } });
      assert.equal(dbInv.acceptedAt, null, "Rejected invitation must NOT be consumed");
      const dbUser = await prisma.user.findUnique({ where: { email: "sg-invite-nomfa@test.local" } });
      assert.equal(dbUser, null, "No user may be created without mandatory MFA enrollment");
    });

    it("G3: pending invitation TOTP secret expires after 15 minutes", async () => {
      const { computeTotpAtStep } = require("../src/utils/totp");
      const inv = await api("/api/admin/invitations", {
        method: "POST",
        token: admin1Tok,
        body: { email: "sg-invite-exp@test.local", name: "Exp MFA Staff", role: "FINANCE" },
      });
      assert.equal(inv.status, 201);
      const rawToken = inv.json.data.inviteToken;
      const inviteId = inv.json.data.invitation.id;

      const mfaStart = await api("/api/auth/accept-invitation/mfa-start", {
        method: "POST",
        body: { token: rawToken },
      });
      assert.equal(mfaStart.status, 200);
      assert.ok(mfaStart.json.data.secret);

      // Backdate pendingTotpSecretExpiresAt past now
      const dbInv = await prisma.staffInvitation.findUnique({ where: { id: inviteId } });
      assert.ok(dbInv.pendingTotpSecretExpiresAt, "pendingTotpSecretExpiresAt must be stored on mfa-start");
      await prisma.staffInvitation.update({
        where: { id: inviteId },
        data: { pendingTotpSecretExpiresAt: new Date(Date.now() - 60_000) },
      });

      const step = Math.floor(Date.now() / 1000 / 30);
      const expiredAccept = await api("/api/auth/accept-invitation", {
        method: "POST",
        body: {
          token: rawToken,
          password: "InviteStrongPass#2026!",
          totpCode: computeTotpAtStep(mfaStart.json.data.secret, step),
        },
      });
      assert.equal(expiredAccept.status, 400);
      assert.equal(expiredAccept.json.code, "MFA_SETUP_EXPIRED");
    });

    it("G4: approving admin NEVER sees temporary password; only requesting admin can claim it ONCE", async () => {
      const reqRes = await api(`/api/admin/users/${custTarget.id}/temp-password/request`, {
        method: "POST",
        token: admin1Tok,
        body: { reason: "Locked customer recovery" },
      });
      assert.equal(reqRes.status, 201);

      const appRes = await api(`/api/admin/users/${custTarget.id}/temp-password/approve`, {
        method: "POST",
        token: admin2Tok,
      });
      assert.equal(appRes.status, 200);
      assert.equal(
        appRes.json.data.temporaryPassword,
        undefined,
        "Approving ADMIN must NEVER receive the temporary password"
      );

      // Approving admin trying to claim must be rejected (403)
      const approverClaim = await api(`/api/admin/users/${custTarget.id}/temp-password/claim`, {
        method: "POST",
        token: admin2Tok,
      });
      assert.equal(approverClaim.status, 403);

      // Requesting admin claims ONCE and gets the real temporary password
      const reqClaim = await api(`/api/admin/users/${custTarget.id}/temp-password/claim`, {
        method: "POST",
        token: admin1Tok,
      });
      assert.equal(reqClaim.status, 200);
      assert.ok(typeof reqClaim.json.data.temporaryPassword === "string" && reqClaim.json.data.temporaryPassword.length >= 12);

      // Second claim fails (single use)
      const secondClaim = await api(`/api/admin/users/${custTarget.id}/temp-password/claim`, {
        method: "POST",
        token: admin1Tok,
      });
      assert.equal(secondClaim.status, 404);
    });

    it("G5: successful password step does NOT reset MFA lockout, and ADMIN unlock clears it", async () => {
      // Ensure mfaUser is MFA-locked from G1
      const before = await prisma.user.findUnique({ where: { id: mfaUser.id } });
      assert.ok(before.mfaLockoutUntil && new Date(before.mfaLockoutUntil) > new Date());

      const pwOk = await api("/api/auth/login", {
        method: "POST",
        body: { email: mfaUser.email, password: sharedPass },
      });
      assert.equal(pwOk.status, 200);
      assert.equal(pwOk.json.data.mfaRequired, true);

      const afterPw = await prisma.user.findUnique({ where: { id: mfaUser.id } });
      assert.equal(afterPw.mfaFailedAttempts, before.mfaFailedAttempts);
      assert.ok(afterPw.mfaLockoutUntil && new Date(afterPw.mfaLockoutUntil) > new Date());

      const unlock = await api(`/api/admin/users/${mfaUser.id}/unlock`, {
        method: "POST",
        token: admin1Tok,
      });
      assert.equal(unlock.status, 200);
      const afterUnlock = await prisma.user.findUnique({ where: { id: mfaUser.id } });
      assert.equal(afterUnlock.mfaFailedAttempts, 0);
      assert.equal(afterUnlock.mfaLockoutUntil, null);
    });

    it("G Check #1: parallel wrong passwords on account A do NOT block valid login on account B", async () => {
      const pwHash = await bcrypt.hash(sharedPass, 4);
      const userA = await prisma.user.create({
        data: { name: "SG Lock A", email: "sg-lock-a@test.local", password: pwHash, role: "CUSTOMER", isActive: true },
      });
      const userB = await prisma.user.create({
        data: { name: "SG Lock B", email: "sg-lock-b@test.local", password: pwHash, role: "CUSTOMER", isActive: true },
      });

      const attack = Promise.all(
        Array.from({ length: 25 }, (_, i) =>
          api("/api/auth/login", {
            method: "POST",
            ip: `192.0.2.${i + 1}`,
            body: { email: userA.email, password: `BadGuess#${i}!` },
          })
        )
      );
      const t0 = Date.now();
      const loginB = await api("/api/auth/login", {
        method: "POST",
        ip: "192.0.2.200",
        body: { email: userB.email, password: sharedPass },
      });
      const elapsedMs = Date.now() - t0;
      await attack;

      assert.equal(loginB.status, 200);
      assert.ok(elapsedMs < 1500, `Account B login took too long (${elapsedMs}ms) during attack on A`);
      console.log(`  [timing] Valid login on account B completed in ${elapsedMs}ms during 25 parallel guesses on account A`);
    });

    it("G Check #2: purgeExpiredTempPasswords clears tempPasswordEnc when 24h window expires unclaimed", async () => {
      const { purgeExpiredTempPasswords } = require("../src/services/admin.service");
      const pwHash = await bcrypt.hash(sharedPass, 4);
      const target = await prisma.user.create({
        data: { name: "SG Purge Target", email: "sg-purge@test.local", password: pwHash, role: "CUSTOMER", isActive: true },
      });

      await api(`/api/admin/users/${target.id}/temp-password/request`, {
        method: "POST",
        token: admin1Tok,
        body: { reason: "Unclaimed purge test" },
      });
      const appRes = await api(`/api/admin/users/${target.id}/temp-password/approve`, {
        method: "POST",
        token: admin2Tok,
      });
      assert.equal(appRes.status, 200);

      const beforeRow = await prisma.tempPasswordRequest.findUnique({ where: { id: appRes.json.data.requestId } });
      assert.ok(beforeRow.tempPasswordEnc, "tempPasswordEnc must exist while unclaimed and unexpired");

      await prisma.user.update({
        where: { id: target.id },
        data: { tempPasswordExpiresAt: new Date(Date.now() - 60_000) },
      });

      const out = await purgeExpiredTempPasswords(new Date());
      assert.ok(out.purgedCount >= 1);

      const afterRow = await prisma.tempPasswordRequest.findUnique({ where: { id: appRes.json.data.requestId } });
      assert.equal(afterRow.tempPasswordEnc, null, "Expired unclaimed tempPasswordEnc MUST be purged");
      const audit = await prisma.auditLog.findFirst({
        where: { action: "TEMP_PASSWORD_PURGED", entityId: target.id },
      });
      assert.ok(audit);
      assert.equal(JSON.stringify(audit.metadata || {}).includes("sg-purge@test.local"), false);
    });

    it("G Check #3: mail-enabled approveTempPasswordReset sends 30m reset link that works once, revokes sessions, clears mustResetPassword, and rejects expired link", async () => {
      const mailer = require("../src/utils/mailer");
      const envMod = require("../src/config/env");
      const sent = [];
      mailer.setMailTransportForTesting((msg) => sent.push(msg));
      process.env.MAIL_PROVIDER = "http";
      envMod.resetEnvCache();

      try {
        const pwHash = await bcrypt.hash(sharedPass, 4);
        const mailUser = await prisma.user.create({
          data: {
            name: "SG Mail User",
            email: "sg-mail@test.local",
            password: pwHash,
            role: "CUSTOMER",
            isActive: true,
            mustResetPassword: true,
          },
        });
        const oldTok = await issueSessionToken(prisma, mailUser);

        const req1 = await api(`/api/admin/users/${mailUser.id}/temp-password/request`, {
          method: "POST",
          token: admin1Tok,
          body: { reason: "Mail link test" },
        });
        assert.equal(req1.status, 201);
        const app1 = await api(`/api/admin/users/${mailUser.id}/temp-password/approve`, {
          method: "POST",
          token: admin2Tok,
        });
        assert.equal(app1.status, 200);
        assert.equal(app1.json.data.deliveredVia, "EMAIL");
        assert.equal(app1.json.data.temporaryPassword, undefined);

        const mailMsg = sent.find((m) => m.template === "password-reset" && m.to === mailUser.email);
        assert.ok(mailMsg && mailMsg.sensitiveMetadata.token, "Reset link token must be sent via mail adapter");
        const rawTok = mailMsg.sensitiveMetadata.token;

        // Works once -> clears mustResetPassword & revokes sessions
        const resetOk = await api("/api/auth/reset-password", {
          method: "POST",
          body: { token: rawTok, newPassword: "BrandNewMailPass#2026!" },
        });
        assert.equal(resetOk.status, 200, JSON.stringify(resetOk.json));
        const afterUser = await prisma.user.findUnique({ where: { id: mailUser.id } });
        assert.equal(afterUser.mustResetPassword, false);
        assert.equal((await api("/api/auth/me", { token: oldTok })).status, 401);

        // Replaying used token fails
        const replay = await api("/api/auth/reset-password", {
          method: "POST",
          body: { token: rawTok, newPassword: "AnotherMailPass#2026!" },
        });
        assert.equal(replay.status, 400);

        // Expired 30-min link fails
        const rawExpired = crypto.randomBytes(32).toString("hex");
        await prisma.passwordResetToken.create({
          data: {
            userId: mailUser.id,
            tokenHash: crypto.createHash("sha256").update(rawExpired).digest("hex"),
            expiresAt: new Date(Date.now() - 60_000),
          },
        });
        const expRes = await api("/api/auth/reset-password", {
          method: "POST",
          body: { token: rawExpired, newPassword: "ExpiredMailPass#2026!" },
        });
        assert.equal(expRes.status, 400);
      } finally {
        mailer.setMailTransportForTesting(null);
        process.env.MAIL_PROVIDER = "disabled";
        envMod.resetEnvCache();
      }
    });

    it("G Check #4: invitation MFA limiter returns real HTTP 429 from PG store on 6th request for same (IP, token)", async () => {
      const prevFlag = process.env.ENABLE_PG_RATE_LIMIT_TEST;
      process.env.ENABLE_PG_RATE_LIMIT_TEST = "true";
      try {
        const limitedApp = require("../src/app").createApp();
        const limitedServer = limitedApp.listen(0, "127.0.0.1");
        await new Promise((r) => limitedServer.once("listening", r));
        const limUrl = `http://127.0.0.1:${limitedServer.address().port}`;
        try {
          const inv1 = await api("/api/admin/invitations", {
            method: "POST",
            token: admin1Tok,
            body: { email: "sg-rl1@test.local", name: "RL Staff 1", role: "UNDERWRITER" },
          });
          const inv2 = await api("/api/admin/invitations", {
            method: "POST",
            token: admin1Tok,
            body: { email: "sg-rl2@test.local", name: "RL Staff 2", role: "UNDERWRITER" },
          });
          const tok1 = inv1.json.data.inviteToken;
          const tok2 = inv2.json.data.inviteToken;

          for (let i = 1; i <= 5; i += 1) {
            const r = await fetch(`${limUrl}/api/auth/accept-invitation/mfa-start`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.77" },
              body: JSON.stringify({ token: tok1 }),
            });
            assert.equal(r.status, 200, `Request ${i} should succeed`);
          }
          const sixth = await fetch(`${limUrl}/api/auth/accept-invitation/mfa-start`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.77" },
            body: JSON.stringify({ token: tok1 }),
          });
          assert.equal(sixth.status, 429, "6th request for same (IP, token) MUST return 429");

          // Different token from same IP must NOT be blocked by inv1's bucket
          const otherTok = await fetch(`${limUrl}/api/auth/accept-invitation/mfa-start`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.77" },
            body: JSON.stringify({ token: tok2 }),
          });
          assert.equal(otherTok.status, 200);
        } finally {
          await new Promise((r) => limitedServer.close(r));
        }
      } finally {
        if (prevFlag === undefined) delete process.env.ENABLE_PG_RATE_LIMIT_TEST;
        else process.env.ENABLE_PG_RATE_LIMIT_TEST = prevFlag;
      }
    });

    it("G Check #5: owner receives email when MFA lockout starts AND Admin security alerts show MFA_ACCOUNT_LOCKED", async () => {
      const mailer = require("../src/utils/mailer");
      const sent = [];
      mailer.setMailTransportForTesting((msg) => sent.push(msg));
      try {
        const pwHash = await bcrypt.hash(sharedPass, 4);
        const { generateTotpSecret } = require("../src/utils/totp");
        const { encryptSecret } = require("../src/utils/encryption");
        const sec = generateTotpSecret(20);
        const staff = await prisma.user.create({
          data: {
            name: "SG Alert Staff",
            email: "sg-alert@test.local",
            password: pwHash,
            role: "FINANCE",
            totpEnabled: true,
            totpSecretEnc: encryptSecret(sec, "v1"),
            totpEnabledAt: new Date(),
            isActive: true,
          },
        });
        const loginRes = await api("/api/auth/login", {
          method: "POST",
          body: { email: staff.email, password: sharedPass },
        });
        const ch = loginRes.json.data.challengeToken;
        for (let i = 0; i < 5; i += 1) {
          await api("/api/auth/mfa/verify", {
            method: "POST",
            ip: `203.0.113.${200 + i}`,
            body: { challengeToken: ch, code: String(200000 + i) },
          });
        }

        const lockEmail = sent.find((m) => m.template === "account-locked" && m.to === staff.email);
        assert.ok(lockEmail, "Account owner MUST receive account-locked email when MFA lockout starts");

        const dash = await api("/api/dashboard/admin", { token: admin1Tok });
        assert.equal(dash.status, 200);
        const alerts = dash.json.data.securityAlerts || [];
        assert.ok(
          alerts.some((a) => a.action === "MFA_ACCOUNT_LOCKED" && a.entityId === staff.id),
          "Admin dashboard securityAlerts MUST include MFA_ACCOUNT_LOCKED"
        );
      } finally {
        mailer.setMailTransportForTesting(null);
      }
    });
  }
);
