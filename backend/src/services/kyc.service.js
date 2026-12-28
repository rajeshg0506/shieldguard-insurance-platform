const crypto = require("crypto");
const prisma = require("../config/prisma");
const { getEnv } = require("../config/env");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { assertNotSelfApproval } = require("../auth/permissions");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");

const KYC_SELECT = {
  id: true,
  customerId: true,
  documentType: true,
  documentNumberMasked: true,
  documentId: true,
  status: true,
  submittedById: true,
  submittedAt: true,
  verifiedById: true,
  verifiedAt: true,
  rejectionReason: true,
  createdAt: true,
  updatedAt: true,
  customer: {
    include: { user: { select: { id: true, name: true, email: true } } },
  },
  document: { select: { id: true, fileName: true, category: true } },
  submittedBy: { select: { id: true, name: true, role: true } },
  verifiedBy: { select: { id: true, name: true, role: true } },
};

function getKycHmacKey() {
  const env = getEnv();
  if (env.KYC_HMAC_KEY && env.KYC_HMAC_KEY.length >= 32) {
    return env.KYC_HMAC_KEY;
  }
  if (env.NODE_ENV === "test") {
    return env.KYC_HMAC_KEY && env.KYC_HMAC_KEY.length >= 16
      ? env.KYC_HMAC_KEY
      : crypto.createHmac("sha256", env.JWT_SECRET).update("shieldguard:kyc-hmac-key:test").digest();
  }
  throw new Error("Dedicated KYC_HMAC_KEY (32+ chars) is required outside test mode");
}

function normalizeDocumentNumber(rawNumber) {
  return String(rawNumber || "").replace(/[\s-]+/g, "").toUpperCase();
}

// Keyed HMAC-SHA256 for duplicate identity detection without storing the full document number.
function computeDocumentNumberHmac(docType, rawNumber) {
  const normalized = normalizeDocumentNumber(rawNumber);
  return crypto
    .createHmac("sha256", getKycHmacKey())
    .update(`${String(docType).toUpperCase()}:${normalized}`)
    .digest("hex");
}

// Full document number is discarded immediately; only masked value + keyed HMAC are stored.
function maskDocumentNumber(docType, rawNumber) {
  const cleaned = normalizeDocumentNumber(rawNumber);
  if (cleaned.length <= 4) return "XXXX";
  const last4 = cleaned.slice(-4);
  if (docType === "AADHAAR") return `XXXX-XXXX-${last4}`;
  if (docType === "PAN" && cleaned.length === 10) {
    return `${cleaned.slice(0, 2)}XXXX${cleaned.slice(6)}`;
  }
  return `${"X".repeat(Math.max(4, cleaned.length - 4))}${last4}`;
}

async function listKycRecords(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};
  if (user.role === "CUSTOMER") {
    where.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    where.customer = { agentId: user.id };
  }
  if (query.status) where.status = query.status;

  const [rows, total] = await Promise.all([
    prisma.kycRecord.findMany({
      where,
      skip,
      take: limit,
      orderBy: { updatedAt: "desc" },
      select: KYC_SELECT,
    }),
    prisma.kycRecord.count({ where }),
  ]);

  return buildPaginatedResponse(rows, total, page, limit);
}

async function getCustomerKyc(user, customerId) {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true, userId: true, agentId: true },
  });
  if (!customer) throw new NotFoundError("Customer not found");
  assertCustomerAccess(user, customer);

  const record = await prisma.kycRecord.findUnique({
    where: { customerId },
    select: KYC_SELECT,
  });
  return record || { customerId, status: "PENDING" };
}

async function submitKyc(actor, data, context = {}) {
  const customerId = actor.role === "CUSTOMER" ? actor.customerId : data.customerId;
  if (!customerId) {
    throw new BadRequestError("A valid customerId is required");
  }

  const masked = maskDocumentNumber(data.documentType, data.documentNumber);
  const hmac = computeDocumentNumberHmac(data.documentType, data.documentNumber);

  const kycId = await prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({
      where: { id: customerId },
      select: { id: true, userId: true, agentId: true },
    });
    if (!customer) throw new NotFoundError("Customer not found");
    assertCustomerAccess(actor, customer);

    if (data.documentId) {
      const doc = await tx.document.findUnique({
        where: { id: data.documentId },
        select: { id: true, customerId: true },
      });
      if (!doc || doc.customerId !== customerId) {
        throw new BadRequestError("KYC proof document must exist and belong to this customer");
      }
    }

    const duplicate = await tx.kycRecord.findFirst({
      where: {
        documentType: data.documentType,
        documentNumberHmac: hmac,
        customerId: { not: customerId },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictError(
        "This identity document is already registered to another customer",
        "DUPLICATE_KYC_DOCUMENT"
      );
    }

    const existing = await tx.kycRecord.findUnique({
      where: { customerId },
      select: { id: true, status: true },
    });
    if (existing && existing.status === "VERIFIED") {
      throw new BadRequestError("KYC is already verified for this customer");
    }

    const saved = existing
      ? await tx.kycRecord.update({
          where: { customerId },
          data: {
            documentType: data.documentType,
            documentNumberMasked: masked,
            documentNumberHmac: hmac,
            documentId: data.documentId || null,
            status: "SUBMITTED",
            submittedById: actor.id,
            submittedAt: new Date(),
            verifiedById: null,
            verifiedAt: null,
            rejectionReason: null,
          },
          select: { id: true },
        })
      : await tx.kycRecord.create({
          data: {
            customerId,
            documentType: data.documentType,
            documentNumberMasked: masked,
            documentNumberHmac: hmac,
            documentId: data.documentId || null,
            status: "SUBMITTED",
            submittedById: actor.id,
            submittedAt: new Date(),
          },
          select: { id: true },
        });

    await recordAudit(
      {
        actorId: actor.id,
        action: "KYC_SUBMITTED",
        entityType: "KycRecord",
        entityId: saved.id,
        metadata: { customerId, documentType: data.documentType, documentNumberMasked: masked },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return saved.id;
  });

  return prisma.kycRecord.findUnique({ where: { id: kycId }, select: KYC_SELECT });
}

async function reviewKyc(actor, id, data, context = {}) {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.kycRecord.findUnique({
      where: { id },
      select: { id: true, customerId: true, status: true, submittedById: true },
    });
    if (!existing) throw new NotFoundError("KYC record not found");
    if (existing.status !== "SUBMITTED") {
      throw new BadRequestError(`Only SUBMITTED KYC records can be reviewed (current: ${existing.status})`);
    }

    assertNotSelfApproval(actor.id, existing.submittedById, "this KYC submission");

    const now = new Date();
    await tx.kycRecord.update({
      where: { id },
      data: {
        status: data.status,
        verifiedById: actor.id,
        verifiedAt: now,
        rejectionReason: data.status === "REJECTED" ? data.rejectionReason : null,
      },
      select: { id: true },
    });

    const customer = await tx.customer.findUnique({
      where: { id: existing.customerId },
      select: { userId: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: data.status === "VERIFIED" ? "KYC_VERIFIED" : "KYC_REJECTED",
        entityType: "KycRecord",
        entityId: id,
        metadata: { customerId: existing.customerId, status: data.status },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "KYC_UPDATED",
          title: `KYC ${data.status}`,
          message:
            data.status === "VERIFIED"
              ? "Your KYC verification has been completed."
              : `Your KYC was rejected: ${data.rejectionReason}`,
          entityType: "KycRecord",
          entityId: id,
        },
        tx
      );
    }
  });

  return prisma.kycRecord.findUnique({ where: { id }, select: KYC_SELECT });
}

module.exports = {
  maskDocumentNumber,
  computeDocumentNumberHmac,
  listKycRecords,
  getCustomerKyc,
  submitKyc,
  reviewKyc,
};
