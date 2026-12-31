const { issueSessionToken } = require("./helpers/testSession");
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const bcrypt = require("bcrypt");

const testDbUrl = process.env.TEST_DATABASE_URL;
const shouldRun = Boolean(testDbUrl);

if (shouldRun) {
  if (testDbUrl === process.env.DATABASE_URL) {
    throw new Error("Refusing to run integration tests against DATABASE_URL");
  }
  const parsed = new URL(testDbUrl);
  const dbName = parsed.pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(`TEST_DATABASE_URL database name must end with '_test' (got '${dbName}')`);
  }
  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL = testDbUrl;
  process.env.JWT_SECRET = process.env.JWT_SECRET || "phase2-pg-test-secret-32-chars-minimum!";
  process.env.BCRYPT_SALT_ROUNDS = "4";
}

describe(
  "Phase 2 real PostgreSQL RBAC, maker-checker & IDOR tests",
  { skip: !shouldRun ? "Set TEST_DATABASE_URL ending in _test to run" : false },
  () => {
    let server;
    let baseUrl;
    let prisma;
    let users = {};
    let tokens = {};
    let custAId;
    let custBId;
    let policyAId;
    let pastDueEndActivePolicyId;
    let proofDocId;
    let propByAgentId;
    let propByUwId;

    function api(pathname, options = {}) {
      return fetch(`${baseUrl}${pathname}`, {
        ...options,
        headers: {
          "Content-Type": "application/json",
          ...(options.headers || {}),
        },
      });
    }

    before(async () => {
      prisma = require("../src/config/prisma");
      const { issueAccessToken } = require("../src/utils/session");
      const { createApp } = require("../src/app");

      const hash = await bcrypt.hash("TestPhase2!123", 4);

      const mkUser = (role, email, name) =>
        prisma.user.create({
          data: { role, email, name, password: hash, isActive: true, passwordVersion: 1 },
        });

      users.admin = await mkUser("ADMIN", "p2-admin@test.local", "Admin");
      users.agentA = await mkUser("AGENT", "p2-agenta@test.local", "Agent A");
      users.agentB = await mkUser("AGENT", "p2-agentb@test.local", "Agent B");
      users.uw = await mkUser("UNDERWRITER", "p2-uw@test.local", "Underwriter 1");
      users.co1 = await mkUser("CLAIMS_OFFICER", "p2-co1@test.local", "Claims Officer 1");
      users.co2 = await mkUser("CLAIMS_OFFICER", "p2-co2@test.local", "Claims Officer 2");
      users.fin1 = await mkUser("FINANCE", "p2-fin1@test.local", "Finance 1");
      users.fin2 = await mkUser("FINANCE", "p2-fin2@test.local", "Finance 2");

      users.custA = await prisma.user.create({
        data: {
          role: "CUSTOMER",
          email: "p2-custa@test.local",
          name: "Customer A",
          password: hash,
          customer: {
            create: {
              agentId: users.agentA.id,
              phone: "+91-9000000010",
              dob: new Date("1990-01-01"),
              address: "10 Test Road",
            },
          },
        },
        include: { customer: true },
      });

      users.custB = await prisma.user.create({
        data: {
          role: "CUSTOMER",
          email: "p2-custb@test.local",
          name: "Customer B",
          password: hash,
          customer: {
            create: {
              agentId: users.agentB.id,
              phone: "+91-9000000020",
              dob: new Date("1992-02-02"),
              address: "20 Test Road",
            },
          },
        },
        include: { customer: true },
      });

      custAId = users.custA.customer.id;
      custBId = users.custB.customer.id;

      for (const [k, u] of Object.entries(users)) {
        tokens[k] = await issueSessionToken(prisma, u);
      }

      const policyA = await prisma.policy.create({
        data: {
          customerId: custAId,
          policyNumber: "POL-P2-A1",
          policyType: "Health",
          premiumAmount: "24000.00",
          coverageAmount: "500000.00",
          deductible: "5000.00",
          billingCycle: "ANNUAL",
          startDate: new Date("2026-01-01"),
          endDate: new Date("2027-12-31"),
          status: "ACTIVE",
          createdById: users.uw.id,
        },
      });
      policyAId = policyA.id;

      // ACTIVE in DB but past endDate to prove createPayment/createClaim check dates directly
      const stalePolicy = await prisma.policy.create({
        data: {
          customerId: custAId,
          policyNumber: "POL-P2-STALE",
          policyType: "Auto",
          premiumAmount: "10000.00",
          coverageAmount: "100000.00",
          deductible: "1000.00",
          billingCycle: "ANNUAL",
          startDate: new Date("2025-01-01"),
          endDate: new Date("2025-12-31"),
          status: "ACTIVE",
        },
      });
      pastDueEndActivePolicyId = stalePolicy.id;

      const proofDoc = await prisma.document.create({
        data: {
          customerId: custAId,
          policyId: policyAId,
          uploadedById: users.fin1.id,
          fileName: "bank-slip.pdf",
          storedName: "p2-bank-slip-uuid.pdf",
          filePath: "/tmp/p2-bank-slip-uuid.pdf",
          mimeType: "application/pdf",
          fileSize: 1024,
          category: "PAYMENT",
        },
      });
      proofDocId = proofDoc.id;

      // Phase 4A requires customer KYC VERIFIED before underwriting approval of proposals.
      await prisma.kycRecord.create({
        data: {
          customerId: custAId,
          documentType: "PAN",
          documentNumberMasked: "ABXXXX234F",
          status: "VERIFIED",
          submittedById: users.custA.id,
          submittedAt: new Date(),
          verifiedById: users.uw.id,
          verifiedAt: new Date(),
        },
      });

      const prop1 = await prisma.proposal.create({
        data: {
          proposalNumber: "PRP-P2-AGENT",
          customerId: custAId,
          policyType: "Health",
          requestedCoverage: "300000.00",
          estimatedPremium: "15000.00",
          status: "PENDING",
          createdById: users.agentA.id,
        },
      });
      propByAgentId = prop1.id;

      const prop2 = await prisma.proposal.create({
        data: {
          proposalNumber: "PRP-P2-UW",
          customerId: custAId,
          policyType: "Health",
          requestedCoverage: "300000.00",
          estimatedPremium: "15000.00",
          status: "PENDING",
          createdById: users.uw.id,
        },
      });
      propByUwId = prop2.id;

      server = http.createServer(createApp());
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (prisma) await prisma.disconnectPrisma();
    });

    it("enforces invitation-only staff creation with single-use hashed token and blocks role escalation", async () => {
      // Non-admin cannot create invitations
      assert.equal(
        (await api("/api/admin/invitations", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.agentA}` },
          body: JSON.stringify({ email: "x@test.local", name: "X", role: "FINANCE" }),
        })).status,
        403
      );

      // Admin cannot invite CUSTOMER
      assert.equal(
        (await api("/api/admin/invitations", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.admin}` },
          body: JSON.stringify({ email: "c@test.local", name: "C", role: "CUSTOMER" }),
        })).status,
        400
      );

      const invRes = await api("/api/admin/invitations", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.admin}` },
        body: JSON.stringify({ email: "new-uw@test.local", name: "New UW", role: "UNDERWRITER" }),
      });
      assert.equal(invRes.status, 201);
      const { inviteToken, invitation } = (await invRes.json()).data;

      // DB never stores raw token
      const dbInv = await prisma.staffInvitation.findUnique({ where: { id: invitation.id } });
      assert.notEqual(dbInv.tokenHash, inviteToken);

      // Stage G2: start mandatory MFA enrollment for staff invitation first
      const mfaStart = await api("/api/auth/accept-invitation/mfa-start", {
        method: "POST",
        body: JSON.stringify({ token: inviteToken }),
      });
      assert.equal(mfaStart.status, 200);
      const { computeTotpAtStep } = require("../src/utils/totp");
      const totpCode = computeTotpAtStep(
        (await mfaStart.json()).data.secret,
        Math.floor(Date.now() / 1000 / 30)
      );

      // Concurrent accept: exactly one succeeds, one fails
      const [a1, a2] = await Promise.all([
        api("/api/auth/accept-invitation", {
          method: "POST",
          body: JSON.stringify({ token: inviteToken, password: "StrongPassword123!", totpCode }),
        }),
        api("/api/auth/accept-invitation", {
          method: "POST",
          body: JSON.stringify({ token: inviteToken, password: "StrongPassword123!", totpCode }),
        }),
      ]);
      const pair = [a1.status, a2.status].sort();
      assert.equal(pair[0], 201);
      assert.ok(pair[1] === 400 || pair[1] === 409, `Expected 400 or 409 for losing concurrent accept, got ${pair[1]}`);

      // Replay fails
      const replay = await api("/api/auth/accept-invitation", {
        method: "POST",
        body: JSON.stringify({ token: inviteToken, password: "StrongPassword123!", totpCode }),
      });
      assert.equal(replay.status, 400);
    });

    it("enforces role matrix across sensitive endpoints including excluding ADMIN from daily approvals", async () => {
      // Policy creation: only UNDERWRITER allowed
      for (const denied of ["admin", "agentA", "co1", "fin1", "custA"]) {
        const res = await api("/api/policies", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens[denied]}` },
          body: JSON.stringify({
            customerId: custAId,
            policyType: "Health",
            premiumAmount: 12000,
            coverageAmount: 200000,
            startDate: "2026-01-01",
            endDate: "2027-01-01",
          }),
        });
        assert.equal(res.status, 403, `Expected 403 for ${denied} on POST /api/policies`);
      }

      // Proposal review: only UNDERWRITER allowed (ADMIN denied!)
      for (const denied of ["admin", "agentA", "co1", "fin1", "custA"]) {
        const res = await api(`/api/proposals/${propByAgentId}/review`, {
          method: "PATCH",
          headers: { Authorization: `Bearer ${tokens[denied]}` },
          body: JSON.stringify({ status: "APPROVED" }),
        });
        assert.equal(res.status, 403, `Expected 403 for ${denied} on proposal review`);
      }

      // UNDERWRITER self-approval blocked!
      const selfProp = await api(`/api/proposals/${propByUwId}/review`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.uw}` },
        body: JSON.stringify({ status: "APPROVED" }),
      });
      assert.equal(selfProp.status, 403);
      assert.equal((await selfProp.json()).code, "SELF_APPROVAL_BLOCKED");

      // UNDERWRITER approves agent's proposal cleanly
      const okProp = await api(`/api/proposals/${propByAgentId}/review`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.uw}` },
        body: JSON.stringify({ status: "APPROVED", reviewNotes: "Risk acceptable" }),
      });
      assert.equal(okProp.status, 200);

      // Admin config & audit logs denied to non-ADMIN
      for (const denied of ["agentA", "uw", "co1", "fin1", "custA"]) {
        assert.equal(
          (await api("/api/admin/config", { headers: { Authorization: `Bearer ${tokens[denied]}` } })).status,
          403
        );
        assert.equal(
          (await api("/api/audit-logs", { headers: { Authorization: `Bearer ${tokens[denied]}` } })).status,
          403
        );
      }

      // Admin updates config with audit trail
      const cfg = await api("/api/admin/config/claims.single_approval_limit_inr", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.admin}` },
        body: JSON.stringify({ value: 50000 }),
      });
      assert.equal(cfg.status, 200);
    });

    it("enforces dual claim approval above limit, blocks self-approval, and restricts payout to FINANCE", async () => {
      // Create claim > 50,000 INR limit (75,000)
      const cRes = await api("/api/claims", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.custA}` },
        body: JSON.stringify({
          policyId: policyAId,
          claimAmount: 75000,
          incidentDate: "2026-06-10",
          reason: "Inpatient cardiac procedure requiring dual officer review",
        }),
      });
      assert.equal(cRes.status, 201);
      const claimId = (await cRes.json()).data.id;

      // ADMIN, AGENT, UNDERWRITER, FINANCE, CUSTOMER cannot review claim
      for (const denied of ["admin", "agentA", "uw", "fin1", "custA"]) {
        assert.equal(
          (await api(`/api/claims/${claimId}/review`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${tokens[denied]}` },
            body: JSON.stringify({ status: "APPROVED", approvedAmount: 70000 }),
          })).status,
          403
        );
      }

      // First CLAIMS_OFFICER approval moves claim to SECOND_APPROVAL_REQUIRED
      const first = await api(`/api/claims/${claimId}/review`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.co1}` },
        body: JSON.stringify({ status: "APPROVED", approvedAmount: 70000, reviewNotes: "Verified bills" }),
      });
      assert.equal(first.status, 200);
      assert.equal((await first.json()).data.status, "SECOND_APPROVAL_REQUIRED");

      // Same CLAIMS_OFFICER CANNOT perform second approval
      const selfSecond = await api(`/api/claims/${claimId}/review`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.co1}` },
        body: JSON.stringify({ status: "APPROVED" }),
      });
      assert.equal(selfSecond.status, 403);
      assert.equal((await selfSecond.json()).code, "SELF_APPROVAL_BLOCKED");

      // Second DIFFERENT CLAIMS_OFFICER approves
      const second = await api(`/api/claims/${claimId}/review`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.co2}` },
        body: JSON.stringify({ status: "APPROVED", reviewNotes: "Second approval granted" }),
      });
      assert.equal(second.status, 200);
      assert.equal((await second.json()).data.status, "APPROVED");

      // Only FINANCE can execute payout
      assert.equal(
        (await api(`/api/claims/${claimId}/payout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.admin}` },
          body: JSON.stringify({ payoutRef: "NEFT-ADMIN-FAIL" }),
        })).status,
        403
      );
      const payout = await api(`/api/claims/${claimId}/payout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.fin1}` },
        body: JSON.stringify({ payoutRef: "NEFT-2026-0001" }),
      });
      assert.equal(payout.status, 200);
      assert.ok((await payout.json()).data.paidAt);
    });

    it("enforces two-person FINANCE offline payment verification, commission, refund, and direct policy dates", async () => {
      // Direct policy date check: ACTIVE row past endDate blocks payment & claim creation
      assert.equal(
        (await api("/api/payments", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.custA}` },
          body: JSON.stringify({ policyId: pastDueEndActivePolicyId, paymentMethod: "UPI" }),
        })).status,
        400
      );
      assert.equal(
        (await api("/api/claims", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.custA}` },
          body: JSON.stringify({
            policyId: pastDueEndActivePolicyId,
            claimAmount: 5000,
            incidentDate: "2025-06-01",
            reason: "Claim on stale ACTIVE policy past endDate",
          }),
        })).status,
        400
      );

      // AGENT & ADMIN cannot record offline payment
      for (const denied of ["agentA", "admin", "uw", "co1", "custA"]) {
        assert.equal(
          (await api("/api/payments/offline", {
            method: "POST",
            headers: { Authorization: `Bearer ${tokens[denied]}` },
            body: JSON.stringify({
              policyId: policyAId,
              billingPeriod: "2026",
              paymentMethod: "BANK_TRANSFER",
              transactionRef: "UTR-FAIL-1234",
              proofDocumentId: proofDocId,
            }),
          })).status,
          403
        );
      }

      // FINANCE 1 records offline payment
      const rec = await api("/api/payments/offline", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.fin1}` },
        body: JSON.stringify({
          policyId: policyAId,
          billingPeriod: "2026",
          paymentMethod: "BANK_TRANSFER",
          transactionRef: "UTR-2026-9988",
          proofDocumentId: proofDocId,
        }),
      });
      assert.equal(rec.status, 201);
      const payId = (await rec.json()).data.id;

      // FINANCE 1 CANNOT verify their own recorded payment
      const selfVerify = await api(`/api/payments/${payId}/verify-offline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.fin1}` },
        body: JSON.stringify({}),
      });
      assert.equal(selfVerify.status, 403);
      assert.equal((await selfVerify.json()).code, "SELF_APPROVAL_BLOCKED");

      // FINANCE 2 verifies -> marks PAID and generates commission for Agent A
      const verified = await api(`/api/payments/${payId}/verify-offline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.fin2}` },
        body: JSON.stringify({ notes: "Bank statement matched" }),
      });
      assert.equal(verified.status, 200);
      assert.equal((await verified.json()).data.paymentStatus, "PAID");

      // Agent A sees own commission (10% of 24000 = 2400); Agent B sees none
      const commA = await (await api("/api/commissions", { headers: { Authorization: `Bearer ${tokens.agentA}` } })).json();
      assert.equal(commA.data.items.length, 1);
      assert.equal(commA.data.items[0].amount, 2400);

      const commB = await (await api("/api/commissions", { headers: { Authorization: `Bearer ${tokens.agentB}` } })).json();
      assert.equal(commB.data.items.length, 0);

      // Verifier (fin2) cannot self-approve refund on same payment
      assert.equal(
        (await api(`/api/payments/${payId}/refund`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.fin2}` },
          body: JSON.stringify({ amount: 1000, refundRef: "REF-SELF" }),
        })).status,
        403
      );

      // FINANCE 1 issues refund + reconciles
      assert.equal(
        (await api(`/api/payments/${payId}/refund`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.fin1}` },
          body: JSON.stringify({ amount: 1000, refundRef: "REF-2026-01" }),
        })).status,
        200
      );
      assert.equal(
        (await api(`/api/payments/${payId}/reconcile`, {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.fin1}` },
        })).status,
        200
      );
    });

    it("prevents IDOR across :id routes for other customers and unassigned agents", async () => {
      assert.equal((await api(`/api/customers/${custAId}`, { headers: { Authorization: `Bearer ${tokens.custB}` } })).status, 403);
      assert.equal((await api(`/api/customers/${custAId}`, { headers: { Authorization: `Bearer ${tokens.agentB}` } })).status, 403);
      assert.equal((await api(`/api/policies/${policyAId}`, { headers: { Authorization: `Bearer ${tokens.custB}` } })).status, 403);
      assert.equal((await api(`/api/policies/${policyAId}`, { headers: { Authorization: `Bearer ${tokens.agentB}` } })).status, 403);
      assert.equal((await api(`/api/proposals/${propByAgentId}`, { headers: { Authorization: `Bearer ${tokens.custB}` } })).status, 403);
      assert.equal((await api(`/api/proposals/${propByAgentId}`, { headers: { Authorization: `Bearer ${tokens.agentB}` } })).status, 403);
      assert.equal((await api(`/api/documents/${proofDocId}/download`, { headers: { Authorization: `Bearer ${tokens.custB}` } })).status, 403);
      assert.equal((await api(`/api/documents/${proofDocId}/download`, { headers: { Authorization: `Bearer ${tokens.agentB}` } })).status, 403);
      assert.equal((await api("/api/commissions", { headers: { Authorization: `Bearer ${tokens.custA}` } })).status, 403);
    });
  }
);
