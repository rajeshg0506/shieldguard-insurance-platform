const fs = require("fs");
const prisma = require("../config/prisma");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { sanitizeDisplayFileName } = require("../utils/generators");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { resolveSafeUploadPath } = require("../middleware/upload.middleware");
const { verifyFileMagicBytes, scanUploadedFile } = require("../utils/fileSecurity");
const { recordAudit } = require("./audit.service");
const { getConfigNumber } = require("./config.service");
const logger = require("../utils/logger");

const DAY_MS = 24 * 60 * 60 * 1000;

function serializeDocument(doc) {
  const { filePath, storedName, deletedById, ...safe } = doc;
  return safe;
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    logger.warn("Failed to delete uploaded file from disk", { error: err.message });
  }
}

async function listDocuments(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = { deletedAt: null };

  if (user.role === "CUSTOMER") {
    where.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    where.customer = { agentId: user.id };
  }

  if (query.customerId) where.customerId = Number(query.customerId);
  if (query.policyId) where.policyId = Number(query.policyId);
  if (query.claimId) where.claimId = Number(query.claimId);
  if (query.category) where.category = query.category;
  if (query.search) {
    where.fileName = { contains: query.search, mode: "insensitive" };
  }

  const [rows, total] = await Promise.all([
    prisma.document.findMany({
      where,
      skip,
      take: limit,
      orderBy: { uploadedAt: "desc" },
      include: {
        customer: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
        policy: { select: { id: true, policyNumber: true, policyType: true } },
        claim: { select: { id: true, claimNumber: true, status: true } },
        uploadedBy: { select: { id: true, name: true, role: true } },
      },
    }),
    prisma.document.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeDocument), total, page, limit);
}

async function uploadDocument(actor, file, body = {}, context = {}) {
  if (!file) {
    throw new BadRequestError("Please attach a file using the 'file' field");
  }

  try {
    // 1. Inspect actual file magic bytes (never trust declared MIME/extension alone).
    verifyFileMagicBytes(file.path, file.originalname);
    // 2. Malware scan hook (fails closed when MALWARE_SCAN_ENABLED=true).
    await scanUploadedFile(file.path);

    let customerId = body.customerId ? Number(body.customerId) : actor.customerId;
    let policy = null;
    let claim = null;

    if (body.claimId) {
      claim = await prisma.claim.findUnique({
        where: { id: Number(body.claimId) },
        include: { policy: true },
      });
      if (!claim) throw new NotFoundError("Claim not found");
      policy = claim.policy;
      customerId = claim.policy.customerId;
    } else if (body.policyId) {
      policy = await prisma.policy.findUnique({
        where: { id: Number(body.policyId) },
      });
      if (!policy) throw new NotFoundError("Policy not found");
      customerId = policy.customerId;
    }

    if (!customerId) {
      throw new BadRequestError("A valid customerId, policyId, or claimId is required");
    }

    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
    });
    if (!customer) {
      throw new NotFoundError("Customer not found");
    }

    assertCustomerAccess(actor, customer);

    if (policy && policy.customerId !== customerId) {
      throw new BadRequestError("Policy does not belong to the specified customer");
    }

    const created = await prisma.document.create({
      data: {
        customerId,
        policyId: policy ? policy.id : null,
        claimId: claim ? claim.id : null,
        uploadedById: actor.id,
        fileName: sanitizeDisplayFileName(file.originalname),
        storedName: file.filename,
        filePath: file.path,
        mimeType: file.mimetype,
        fileSize: file.size,
        category: body.category || (claim ? "CLAIM" : policy ? "POLICY" : "OTHER"),
      },
      select: { id: true, fileName: true, category: true, fileSize: true },
    });

    const doc = await prisma.document.findUnique({
      where: { id: created.id },
      include: {
        customer: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
        policy: { select: { id: true, policyNumber: true, policyType: true } },
        claim: { select: { id: true, claimNumber: true, status: true } },
        uploadedBy: { select: { id: true, name: true, role: true } },
      },
    });

    await recordAudit({
      actorId: actor.id,
      action: "DOCUMENT_UPLOADED",
      entityType: "Document",
      entityId: doc.id,
      metadata: {
        category: doc.category,
        fileSize: doc.fileSize,
      },
      ipAddress: context.ipAddress,
    });

    return serializeDocument(doc);
  } catch (err) {
    safeUnlink(file?.path);
    throw err;
  }
}

async function getDocumentForDownload(actor, id) {
  const doc = await prisma.document.findUnique({
    where: { id },
    include: { customer: true },
  });
  if (!doc || doc.deletedAt !== null) {
    throw new NotFoundError("Document not found");
  }

  assertCustomerAccess(actor, doc.customer);

  const absolutePath = resolveSafeUploadPath(doc.storedName);
  if (!fs.existsSync(absolutePath)) {
    throw new NotFoundError("Document file is missing from storage");
  }

  return {
    doc: serializeDocument(doc),
    absolutePath,
  };
}

async function deleteDocument(actor, id, context = {}) {
  const doc = await prisma.$transaction(async (tx) => {
    const existing = await tx.document.findUnique({
      where: { id },
      include: { customer: true },
    });
    if (!existing || existing.deletedAt !== null) {
      throw new NotFoundError("Document not found");
    }

    assertCustomerAccess(actor, existing.customer);

    if (existing.claimId !== null) {
      throw new ConflictError(
        "Evidence document attached to a claim cannot be deleted",
        "DOCUMENT_IN_USE"
      );
    }

    const kycCount = await tx.kycRecord.count({ where: { documentId: id } });
    const claimDocReqCount = await tx.claimDocumentRequest.count({ where: { documentId: id } });
    const paymentProofCount = await tx.premiumPayment.count({ where: { proofDocumentId: id } });

    if (kycCount > 0) {
      throw new ConflictError(
        "Evidence document referenced by a KYC record cannot be deleted",
        "DOCUMENT_IN_USE"
      );
    }
    if (claimDocReqCount > 0) {
      throw new ConflictError(
        "Evidence document referenced by a claim document request cannot be deleted",
        "DOCUMENT_IN_USE"
      );
    }
    if (paymentProofCount > 0) {
      throw new ConflictError(
        "Evidence document referenced as offline payment proof cannot be deleted",
        "DOCUMENT_IN_USE"
      );
    }

    await tx.document.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        deletedById: actor.id,
        deletedReason: "USER_DELETE",
      },
    });

    return existing;
  });

  await recordAudit({
    actorId: actor.id,
    action: "DOCUMENT_SOFT_DELETED",
    entityType: "Document",
    entityId: id,
    metadata: { category: doc.category, retentionKept: true },
    ipAddress: context.ipAddress,
  });

  return { deleted: true, softDeleted: true, id };
}

async function listDeletedDocuments(actor, query = {}, context = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = { deletedAt: { not: null } };
  if (query.category) where.category = query.category;
  if (query.customerId) where.customerId = Number(query.customerId);

  const [rows, total] = await Promise.all([
    prisma.document.findMany({
      where,
      skip,
      take: limit,
      orderBy: { deletedAt: "desc" },
      include: {
        customer: { select: { id: true, userId: true } },
        policy: { select: { id: true, policyNumber: true, policyType: true } },
        claim: { select: { id: true, claimNumber: true, status: true } },
      },
    }),
    prisma.document.count({ where }),
  ]);

  await recordAudit({
    actorId: actor.id,
    action: "DOCUMENT_DELETED_LIST_VIEWED",
    entityType: "Document",
    metadata: { count: rows.length },
    ipAddress: context.ipAddress,
  });

  return buildPaginatedResponse(rows.map(serializeDocument), total, page, limit);
}

async function getDeletedDocumentForDownload(actor, id, context = {}) {
  const doc = await prisma.document.findUnique({
    where: { id },
    include: { customer: { select: { id: true, userId: true } } },
  });
  if (!doc || doc.deletedAt === null) {
    throw new NotFoundError("Soft-deleted document not found");
  }
  if (doc.purgedAt !== null) {
    throw new NotFoundError("Document file has already been purged past retention");
  }

  const absolutePath = resolveSafeUploadPath(doc.storedName);
  if (!fs.existsSync(absolutePath)) {
    throw new NotFoundError("Document file is missing from storage");
  }

  await recordAudit({
    actorId: actor.id,
    action: "DOCUMENT_DELETED_DOWNLOADED",
    entityType: "Document",
    entityId: doc.id,
    metadata: { category: doc.category, legalHold: Boolean(doc.legalHold) },
    ipAddress: context.ipAddress,
  });

  return {
    doc: serializeDocument(doc),
    absolutePath,
  };
}

async function setDocumentLegalHold(actor, id, data, context = {}) {
  const existing = await prisma.document.findUnique({
    where: { id },
    select: { id: true, category: true, legalHold: true, purgedAt: true },
  });
  if (!existing) {
    throw new NotFoundError("Document not found");
  }
  if (existing.purgedAt !== null && data.legalHold) {
    throw new BadRequestError("Cannot place a legal hold on an already purged document");
  }

  const updated = await prisma.document.update({
    where: { id },
    data: {
      legalHold: data.legalHold,
      legalHoldReason: data.legalHold ? data.reason || "Legal hold enabled" : null,
    },
  });

  await recordAudit({
    actorId: actor.id,
    action: "DOCUMENT_LEGAL_HOLD_UPDATED",
    entityType: "Document",
    entityId: id,
    metadata: {
      category: existing.category,
      previousLegalHold: existing.legalHold,
      nextLegalHold: data.legalHold,
    },
    ipAddress: context.ipAddress,
  });

  return serializeDocument(updated);
}

async function purgeSoftDeletedDocuments(now = new Date()) {
  const retentionDays = await getConfigNumber("document.soft_delete_retention_days", 90);
  const erasureRetentionDays = await getConfigNumber("document.erasure_retention_days", 7);
  const normalCutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const erasureCutoff = new Date(now.getTime() - erasureRetentionDays * DAY_MS);

  const candidates = await prisma.document.findMany({
    where: {
      purgedAt: null,
      legalHold: false,
      OR: [
        { deletedReason: "PRIVACY_ERASURE", deletedAt: { lte: erasureCutoff } },
        {
          OR: [{ deletedReason: null }, { deletedReason: { not: "PRIVACY_ERASURE" } }],
          deletedAt: { lte: normalCutoff },
        },
      ],
    },
    select: { id: true, category: true, deletedReason: true, storedName: true, filePath: true },
  });

  let purgedCount = 0;
  for (const doc of candidates) {
    try {
      const safePath = resolveSafeUploadPath(doc.storedName);
      safeUnlink(safePath);
    } catch {
      safeUnlink(doc.filePath);
    }
    await prisma.document.update({
      where: { id: doc.id },
      data: { purgedAt: now },
      select: { id: true },
    });
    await recordAudit({
      actorId: null,
      action: "DOCUMENT_PURGED",
      entityType: "Document",
      entityId: doc.id,
      metadata: {
        category: doc.category,
        deletedReason: doc.deletedReason || "USER_DELETE",
        retentionDays: doc.deletedReason === "PRIVACY_ERASURE" ? erasureRetentionDays : retentionDays,
      },
    });
    purgedCount += 1;
  }

  const heldCount = await prisma.document.count({
    where: {
      purgedAt: null,
      legalHold: true,
      OR: [
        { deletedReason: "PRIVACY_ERASURE", deletedAt: { lte: erasureCutoff } },
        {
          OR: [{ deletedReason: null }, { deletedReason: { not: "PRIVACY_ERASURE" } }],
          deletedAt: { lte: normalCutoff },
        },
      ],
    },
  });

  return { retentionDays, erasureRetentionDays, cutoff: normalCutoff, erasureCutoff, purgedCount, skippedLegalHoldCount: heldCount };
}

module.exports = {
  listDocuments,
  uploadDocument,
  getDocumentForDownload,
  deleteDocument,
  listDeletedDocuments,
  getDeletedDocumentForDownload,
  setDocumentLegalHold,
  purgeSoftDeletedDocuments,
  serializeDocument,
};
