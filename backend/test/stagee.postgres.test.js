const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TEST_DB_URL = process.env.TEST_DATABASE_URL || "";
const shouldRun = /_test(\?|$)/i.test(TEST_DB_URL);

function randomPassword() {
  return `Se!${crypto.randomBytes(12).toString("hex")}9A`;
}

describe(
  "Stage E: document retention/legal hold/purge, privacy erasure docs & policy maker-checker",
  { skip: !shouldRun },
  () => {
    let app;
    let prisma;
    let server;
    let baseUrl;
    let tmpUploadDir;
    let users = {};
    let tokens = {};
    let customer;
    let activePolicy;

    async function api(urlPath, options = {}) {
      const headers = { ...(options.headers || {}) };
      if (!(options.body instanceof FormData) && !headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(`${baseUrl}${urlPath}`, { ...options, headers });
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      return { res, status: res.status, json };
    }

    async function uploadPdf(token, { customerId, category = "OTHER", name = "doc.pdf" }) {
      const form = new FormData();
      form.append(
        "file",
        new Blob(["%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"], { type: "application/pdf" }),
        name
      );
      form.append("customerId", String(customerId));
      form.append("category", category);
      const out = await api("/api/documents", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      assert.equal(out.status, 201, `Upload failed: ${JSON.stringify(out.json)}`);
      return out.json.data;
    }

    before(async () => {
      tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-stagee-"));
      process.env.DATABASE_URL = TEST_DB_URL;
      process.env.NODE_ENV = "test";
      process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
      process.env.KYC_HMAC_KEY = crypto.randomBytes(32).toString("hex");
      process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
      process.env.PRIVATE_UPLOAD_DIR = tmpUploadDir;
      process.env.BCRYPT_SALT_ROUNDS = "4";

      require("../src/config/env").resetEnvCache();
      prisma = require("../src/config/prisma");
      app = require("../src/app");
      const { issueSessionToken } = require("./helpers/testSession");
      const bcrypt = require("bcrypt");

      const pwHash = await bcrypt.hash(randomPassword(), 4);

      users.admin = await prisma.user.create({
        data: { name: "SE Admin", email: "se-admin@test.local", password: pwHash, role: "ADMIN", totpEnabled: true },
      });
      users.uw1 = await prisma.user.create({
        data: { name: "SE UW1", email: "se-uw1@test.local", password: pwHash, role: "UNDERWRITER", totpEnabled: true },
      });
      users.uw2 = await prisma.user.create({
        data: { name: "SE UW2", email: "se-uw2@test.local", password: pwHash, role: "UNDERWRITER", totpEnabled: true },
      });
      users.cust = await prisma.user.create({
        data: { name: "SE Cust", email: "se-cust@test.local", password: pwHash, role: "CUSTOMER" },
      });
      customer = await prisma.customer.create({
        data: {
          userId: users.cust.id,
          phone: "9999900001",
          dob: new Date("1990-01-01"),
          address: "10 Test Lane",
        },
      });
      users.cust.customer = customer;

      for (const [k, u] of Object.entries(users)) {
        tokens[k] = await issueSessionToken(prisma, u);
      }

      const start = new Date();
      const end = new Date(start.getTime() + 365 * 24 * 60 * 60 * 1000);
      activePolicy = await prisma.policy.create({
        data: {
          customerId: customer.id,
          policyNumber: "POL-SE-001",
          policyType: "Auto",
          premiumAmount: 12000,
          coverageAmount: 500000,
          billingCycle: "ANNUAL",
          startDate: start,
          endDate: end,
          status: "ACTIVE",
        },
      });

      server = app.listen(0);
      await new Promise((r) => server.once("listening", r));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      if (server) await new Promise((r) => server.close(r));
      if (prisma) await prisma.$disconnect();
      if (tmpUploadDir && fs.existsSync(tmpUploadDir)) {
        fs.rmSync(tmpUploadDir, { recursive: true, force: true });
      }
    });

    it("Check #3a: retention purge removes expired non-held soft-deleted docs, skips legalHold, and ADMIN can retrieve soft-deleted docs with audit", async () => {
      const { purgeSoftDeletedDocuments } = require("../src/services/document.service");

      const docPurge = await uploadPdf(tokens.cust, { customerId: customer.id, category: "OTHER", name: "old-personal.pdf" });
      const docHold = await uploadPdf(tokens.cust, { customerId: customer.id, category: "OTHER", name: "held-doc.pdf" });

      // Non-ADMIN cannot list deleted docs or toggle legal hold
      assert.equal(
        (await api("/api/documents/deleted", { headers: { Authorization: `Bearer ${tokens.cust}` } })).status,
        403
      );
      assert.equal(
        (
          await api(`/api/documents/${docHold.id}/legal-hold`, {
            method: "PATCH",
            headers: { Authorization: `Bearer ${tokens.uw1}` },
            body: JSON.stringify({ legalHold: true, reason: "Unauthorized try" }),
          })
        ).status,
        403
      );

      // ADMIN places legal hold on docHold
      const holdRes = await api(`/api/documents/${docHold.id}/legal-hold`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.admin}` },
        body: JSON.stringify({ legalHold: true, reason: "Ongoing dispute" }),
      });
      assert.equal(holdRes.status, 200);
      assert.equal(holdRes.json.data.legalHold, true);

      // Soft-delete both docs and backdate deletedAt beyond 90 days
      await api(`/api/documents/${docPurge.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${tokens.cust}` },
      });
      await api(`/api/documents/${docHold.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${tokens.cust}` },
      });
      const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
      await prisma.document.updateMany({
        where: { id: { in: [docPurge.id, docHold.id] } },
        data: { deletedAt: oldDate },
      });

      // ADMIN retrieves soft-deleted list & downloads before purge
      const listDel = await api("/api/documents/deleted", {
        headers: { Authorization: `Bearer ${tokens.admin}` },
      });
      assert.equal(listDel.status, 200);
      assert.ok(listDel.json.data.items.some((d) => d.id === docPurge.id));
      assert.equal(listDel.json.data.items[0].storedName, undefined);

      const dlDel = await fetch(`${baseUrl}/api/documents/deleted/${docHold.id}/download`, {
        headers: { Authorization: `Bearer ${tokens.admin}` },
      });
      assert.equal(dlDel.status, 200);
      assert.equal(dlDel.headers.get("x-content-type-options"), "nosniff");

      const dbPurgeBefore = await prisma.document.findUnique({ where: { id: docPurge.id } });
      const dbHoldBefore = await prisma.document.findUnique({ where: { id: docHold.id } });
      assert.equal(fs.existsSync(path.join(tmpUploadDir, dbPurgeBefore.storedName)), true);
      assert.equal(fs.existsSync(path.join(tmpUploadDir, dbHoldBefore.storedName)), true);

      // Run purge job
      const result = await purgeSoftDeletedDocuments(new Date());
      assert.equal(result.purgedCount, 1);
      assert.equal(result.skippedLegalHoldCount, 1);

      const dbPurgeAfter = await prisma.document.findUnique({ where: { id: docPurge.id } });
      const dbHoldAfter = await prisma.document.findUnique({ where: { id: docHold.id } });
      assert.ok(dbPurgeAfter.purgedAt, "Expired non-held doc must be marked purged");
      assert.equal(fs.existsSync(path.join(tmpUploadDir, dbPurgeBefore.storedName)), false);
      assert.equal(dbHoldAfter.purgedAt, null, "Legal-held doc must NOT be purged");
      assert.equal(fs.existsSync(path.join(tmpUploadDir, dbHoldBefore.storedName)), true);

      const dlPurged = await fetch(`${baseUrl}/api/documents/deleted/${docPurge.id}/download`, {
        headers: { Authorization: `Bearer ${tokens.admin}` },
      });
      assert.equal(dlPurged.status, 404);
    });

    it("Check #3b: privacy erasure retains statutory docs, soft-deletes personal OTHER docs, and audits without PII", async () => {
      const statutoryDoc = await uploadPdf(tokens.cust, { customerId: customer.id, category: "KYC", name: "kyc-proof.pdf" });
      const personalDoc = await uploadPdf(tokens.cust, { customerId: customer.id, category: "OTHER", name: "personal-note.pdf" });

      const erReq = await api("/api/privacy/erasure", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.cust}` },
        body: JSON.stringify({ reason: "Please erase my non-statutory personal data" }),
      });
      assert.equal(erReq.status, 201, JSON.stringify(erReq.json));

      const rev = await api(`/api/privacy/requests/${erReq.json.data.id}/review`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.admin}` },
        body: JSON.stringify({
          status: "PARTIALLY_COMPLETED",
          reviewNotes: "Retained statutory KYC/policy records and removed personal files.",
        }),
      });
      assert.equal(rev.status, 200, JSON.stringify(rev.json));
      assert.ok(rev.json.data.retainedSummary.retainedCounts.statutoryDocuments >= 1);
      assert.ok(rev.json.data.retainedSummary.removedCounts.nonStatutoryDocumentsSoftDeleted >= 1);

      const dbStat = await prisma.document.findUnique({ where: { id: statutoryDoc.id } });
      const dbPers = await prisma.document.findUnique({ where: { id: personalDoc.id } });
      assert.equal(dbStat.deletedAt, null, "Statutory KYC document MUST be retained");
      assert.ok(dbPers.deletedAt, "Non-statutory personal OTHER document MUST be soft-deleted");

      const audit = await prisma.auditLog.findFirst({
        where: { action: "PRIVACY_ERASURE_PARTIALLY_COMPLETED", entityId: erReq.json.data.id },
      });
      assert.ok(audit);
      const metaStr = JSON.stringify(audit.metadata || {});
      assert.equal(metaStr.includes("se-cust@test.local"), false);
      assert.equal(metaStr.includes("9999900001"), false);
    });

    it("Stage E1: policy cancellation outside free-look and cover/premium/term edits require a different UNDERWRITER", async () => {
      // Direct PATCH cannot alter coverageAmount, premiumAmount, or endDate
      const badPatch = await api(`/api/policies/${activePolicy.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${tokens.uw1}` },
        body: JSON.stringify({ coverageAmount: 999999 }),
      });
      assert.equal(badPatch.status, 400);

      // COVERAGE_CHANGE request -> self-approval blocked -> second UW approves
      const covReq = await api(`/api/policies/${activePolicy.id}/change-requests`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.uw1}` },
        body: JSON.stringify({
          changeType: "COVERAGE_CHANGE",
          reason: "Customer upgraded sum insured",
          proposedValues: { coverageAmount: 750000 },
        }),
      });
      assert.equal(covReq.status, 201, JSON.stringify(covReq.json));

      const selfCov = await api(`/api/policies/change-requests/${covReq.json.data.id}/review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.uw1}` },
        body: JSON.stringify({ decision: "APPROVED", reviewNotes: "Self try" }),
      });
      assert.equal(selfCov.status, 403);
      assert.equal(selfCov.json.code, "SELF_APPROVAL_BLOCKED");

      const okCov = await api(`/api/policies/change-requests/${covReq.json.data.id}/review`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.uw2}` },
        body: JSON.stringify({ decision: "APPROVED", reviewNotes: "Verified underwriting docs" }),
      });
      assert.equal(okCov.status, 200);
      assert.equal(Number((await prisma.policy.findUnique({ where: { id: activePolicy.id } })).coverageAmount), 750000);

      // Cancel outside free-look -> 202 pending approval (policy stays ACTIVE until UW2 approves)
      const cancelReq = await api(`/api/policies/${activePolicy.id}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.uw1}` },
        body: JSON.stringify({ reason: "Customer requested cancellation after term" }),
      });
      assert.equal(cancelReq.status, 202, JSON.stringify(cancelReq.json));
      assert.equal((await prisma.policy.findUnique({ where: { id: activePolicy.id } })).status, "ACTIVE");

      const selfCancel = await api(
        `/api/policies/change-requests/${cancelReq.json.data.changeRequest.id}/review`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.uw1}` },
          body: JSON.stringify({ decision: "APPROVED", reviewNotes: "Self cancel" }),
        }
      );
      assert.equal(selfCancel.status, 403);

      const okCancel = await api(
        `/api/policies/change-requests/${cancelReq.json.data.changeRequest.id}/review`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${tokens.uw2}` },
          body: JSON.stringify({ decision: "APPROVED", reviewNotes: "Confirmed cancellation request" }),
        }
      );
      assert.equal(okCancel.status, 200);
      assert.equal((await prisma.policy.findUnique({ where: { id: activePolicy.id } })).status, "CANCELLED");
    });
  }
);
