const fs = require("fs");
const prisma = require("../config/prisma");
const { BadRequestError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { sanitizeDisplayFileName } = require("../utils/generators");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { resolveSafeUploadPath } = require("../middleware/upload.middleware");
const { recordAudit } = require("./audit.service");
const logger = require("../utils/logger");

function serializeDocument(doc) {
  const { filePath, ...safe } = doc;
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
  const where = {};

  if (user.role === "CUSTOMER") {
    where.customer = { userId: user.id };
  } else if (user.role === "AGENT") {
    where.customer = { OR: [{ agentId: user.id }, { agentId: null }] };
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

    const doc = await prisma.document.create({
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
        fileName: doc.fileName,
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
  if (!doc) {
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
  const doc = await prisma.document.findUnique({
    where: { id },
    include: { customer: true },
  });
  if (!doc) {
    throw new NotFoundError("Document not found");
  }

  assertCustomerAccess(actor, doc.customer);

  await prisma.document.delete({ where: { id } });

  try {
    const safePath = resolveSafeUploadPath(doc.storedName);
    safeUnlink(safePath);
  } catch {
    safeUnlink(doc.filePath);
  }

  await recordAudit({
    actorId: actor.id,
    action: "DOCUMENT_DELETED",
    entityType: "Document",
    entityId: id,
    metadata: { fileName: doc.fileName },
    ipAddress: context.ipAddress,
  });

  return { deleted: true, id };
}

module.exports = {
  listDocuments,
  uploadDocument,
  getDocumentForDownload,
  deleteDocument,
  serializeDocument,
};
