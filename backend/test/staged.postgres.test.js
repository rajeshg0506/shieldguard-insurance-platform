const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { issueSessionToken } = require("./helpers/testSession");

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

describe("Stage D: Evidence document retention, soft delete, ownership & zero storedName leak", { skip: !TEST_DB_URL }, () => {
  let prisma;
  let disconnectPrisma;
  let server;
  let baseUrl;
  let tmpUploadDir;
  let custA;
  let custAUser;
  let custATok;
  let custBTok;
  let agentTok;
  let fin1;
  let policy;
  let claim;

  async function apiJson(pathname, { method = "GET", token, body } = {}) {
    const isForm = body instanceof FormData;
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        ...(isForm ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  async function uploadPdf(token, extra = {}) {
    const form = new FormData();
    form.append("file", new Blob(["%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"], { type: "application/pdf" }), `ev-${Date.now()}.pdf`);
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null) form.append(k, String(v));
    }
    const res = await apiJson("/api/documents", { method: "POST", token, body: form });
    assert.equal(res.status, 201, `upload failed: ${JSON.stringify(res.json)}`);
    return res.json.data;
  }

  before(async () => {
    tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-sd-up-"));
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.JWT_SECRET = "staged-pg-test-secret-at-least-32-chars!";
    process.env.KYC_HMAC_KEY = "staged-hmac-test-key-at-least-32-chars!";
    process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.PRIVATE_UPLOAD_DIR = tmpUploadDir;
    process.env.BCRYPT_SALT_ROUNDS = "4";

    const envMod = require("../src/config/env");
    envMod.resetEnvCache();
    prisma = require("../src/config/prisma");
    disconnectPrisma = prisma.disconnectPrisma;
    const bcrypt = require("bcrypt");
    const hash = await bcrypt.hash("StrongSDPass#99!", 4);

    const agent = await prisma.user.create({
      data: { name: "SD Agent", email: "sd-agent@test.local", password: hash, role: "AGENT", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    fin1 = await prisma.user.create({
      data: { name: "SD Fin1", email: "sd-fin1@test.local", password: hash, role: "FINANCE", isActive: true, totpEnabled: true, passwordVersion: 1 },
    });
    custAUser = await prisma.user.create({
      data: { name: "SD Cust A", email: "sd-custa@test.local", password: hash, role: "CUSTOMER", isActive: true, passwordVersion: 1 },
    });
    custA = await prisma.customer.create({
      data: { userId: custAUser.id, agentId: agent.id, phone: "9822200001", dob: new Date("1991-01-01"), address: "1 SD Way" },
    });
    const custBUser = await prisma.user.create({
      data: { name: "SD Cust B", email: "sd-custb@test.local", password: hash, role: "CUSTOMER", isActive: true, passwordVersion: 1 },
    });
    await prisma.customer.create({
      data: { userId: custBUser.id, agentId: null, phone: "9822200002", dob: new Date("1992-01-01"), address: "2 SD Way" },
    });

    policy = await prisma.policy.create({
      data: {
        customerId: custA.id,
        policyNumber: `POL-SD-${Date.now()}`,
        policyType: "Health",
        premiumAmount: "10000.00",
        coverageAmount: "500000.00",
        deductible: "5000.00",
        billingCycle: "ANNUAL",
        startDate: new Date(Date.now() - 10 * 86400_000),
        endDate: new Date(Date.now() + 355 * 86400_000),
        issuedAt: new Date(Date.now() - 10 * 86400_000),
        status: "ACTIVE",
      },
    });
    claim = await prisma.claim.create({
      data: {
        policyId: policy.id,
        claimNumber: `CLM-SD-${Date.now()}`,
        claimAmount: "20000.00",
        reason: "Evidence retention test claim",
        incidentDate: new Date(Date.now() - 2 * 86400_000),
        status: "INTIMATED",
      },
    });

    agentTok = await issueSessionToken(prisma, agent);
    custATok = await issueSessionToken(prisma, custAUser);
    custBTok = await issueSessionToken(prisma, custBUser);

    const { createApp } = require("../src/app");
    const app = createApp();
    await new Promise((r) => { server = app.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; r(); }); });
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (disconnectPrisma) await disconnectPrisma();
    fs.rmSync(tmpUploadDir, { recursive: true, force: true });
  });

  it("D1: blocks deleting documents referenced by KycRecord, Claim, ClaimDocumentRequest, or offline payment proof", async () => {
    // 1. KycRecord reference
    const kycDoc = await uploadPdf(custATok, { customerId: custA.id, category: "KYC" });
    await prisma.kycRecord.create({
      data: {
        customerId: custA.id,
        documentType: "PAN",
        documentNumberMasked: "ABXXXX234F",
        documentId: kycDoc.id,
        status: "SUBMITTED",
      },
    });
    assert.equal((await apiJson(`/api/documents/${kycDoc.id}`, { method: "DELETE", token: custATok })).status, 409);

    // 2. Claim attachment reference
    const claimDoc = await uploadPdf(custATok, { claimId: claim.id, category: "CLAIM" });
    assert.equal((await apiJson(`/api/documents/${claimDoc.id}`, { method: "DELETE", token: agentTok })).status, 409);

    // 3. ClaimDocumentRequest reference
    const reqDoc = await uploadPdf(custATok, { customerId: custA.id, category: "CLAIM" });
    await prisma.claimDocumentRequest.create({
      data: {
        claimId: claim.id,
        requestedById: fin1.id,
        title: "Hospital bill",
        documentId: reqDoc.id,
        status: "FULFILLED",
      },
    });
    assert.equal((await apiJson(`/api/documents/${reqDoc.id}`, { method: "DELETE", token: custATok })).status, 409);

    // 4. Offline payment proof reference
    const proofDoc = await uploadPdf(custATok, { customerId: custA.id, category: "PAYMENT" });
    await prisma.premiumPayment.create({
      data: {
        policyId: policy.id,
        receiptNumber: `RCP-SD-${Date.now()}`,
        billingPeriod: "2026-SD",
        amount: "10000.00",
        paymentDate: new Date(),
        paymentStatus: "PENDING",
        paymentMethod: "BANK_TRANSFER",
        isOffline: true,
        proofDocumentId: proofDoc.id,
      },
    });
    assert.equal((await apiJson(`/api/documents/${proofDoc.id}`, { method: "DELETE", token: custATok })).status, 409);
  });

  it("D1: soft-deletes unreferenced documents, keeps file on disk for retention, hides from list/download, and audits deletion", async () => {
    const freeDoc = await uploadPdf(custATok, { customerId: custA.id, category: "OTHER" });
    const rowBefore = await prisma.document.findUnique({ where: { id: freeDoc.id } });
    assert.ok(fs.existsSync(rowBefore.filePath));

    const del = await apiJson(`/api/documents/${freeDoc.id}`, { method: "DELETE", token: custATok });
    assert.equal(del.status, 200);

    const rowAfter = await prisma.document.findUnique({ where: { id: freeDoc.id } });
    assert.ok(rowAfter, "Soft-deleted document row MUST remain in DB");
    assert.ok(rowAfter.deletedAt, "deletedAt must be populated");
    assert.equal(rowAfter.deletedById, custAUser.id);
    assert.ok(fs.existsSync(rowAfter.filePath), "File must remain on disk until retention ends");

    const list = await apiJson("/api/documents?limit=100", { token: custATok });
    assert.equal((list.json.data?.items || []).some((d) => d.id === freeDoc.id), false);

    const dl = await fetch(`${baseUrl}/api/documents/${freeDoc.id}/download`, {
      headers: { Authorization: `Bearer ${custATok}` },
    });
    assert.equal(dl.status, 404);

    const audit = await prisma.auditLog.findFirst({
      where: { action: "DOCUMENT_SOFT_DELETED", entityId: freeDoc.id },
    });
    assert.ok(audit, "Expected DOCUMENT_SOFT_DELETED audit record");
  });

  it("D2: enforces ownership on every download and NEVER exposes storedName or filePath to clients", async () => {
    const doc = await uploadPdf(custATok, { policyId: policy.id, category: "POLICY" });
    assert.equal(doc.storedName, undefined, "Upload response must NEVER expose storedName");
    assert.equal(doc.filePath, undefined, "Upload response must NEVER expose filePath");

    const list = await apiJson("/api/documents?limit=100", { token: custATok });
    const listed = (list.json.data?.items || []).find((d) => d.id === doc.id);
    assert.ok(listed);
    assert.equal(listed.storedName, undefined, "List response must NEVER expose storedName");
    assert.equal(listed.filePath, undefined, "List response must NEVER expose filePath");

    const polDetail = await apiJson(`/api/policies/${policy.id}`, { token: custATok });
    const polDoc = (polDetail.json.data?.documents || []).find((d) => d.id === doc.id);
    assert.ok(polDoc);
    assert.equal(polDoc.storedName, undefined, "Policy detail response must NEVER expose storedName");
    assert.equal(polDoc.filePath, undefined, "Policy detail response must NEVER expose filePath");

    // Cross-customer IDOR download attempt -> 403
    const idorDl = await fetch(`${baseUrl}/api/documents/${doc.id}/download`, {
      headers: { Authorization: `Bearer ${custBTok}` },
    });
    assert.equal(idorDl.status, 403);
  });
});
