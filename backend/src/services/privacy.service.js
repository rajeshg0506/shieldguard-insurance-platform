const prisma = require("../config/prisma");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");
const { assertNotSelfApproval } = require("../auth/permissions");
const { generateReference } = require("../utils/generators");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { toNumber } = require("../utils/money");
const { bumpPasswordVersion } = require("../utils/session");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { getConfigNumber, getConfigValue } = require("./config.service");

const CONSENT_PURPOSES = Object.freeze([
  { purpose: "SERVICE_ESSENTIAL", label: "Essential Policy & Claim Servicing", mandatory: true },
  { purpose: "MARKETING_EMAIL", label: "Product Updates & Renewal Offers (Email)", mandatory: false },
  { purpose: "SMS_ALERTS", label: "SMS Reminders & Service Alerts", mandatory: false },
  { purpose: "ANALYTICS", label: "Usage Analytics to Improve Portal Experience", mandatory: false },
]);

const PRIVACY_REQUEST_INCLUDE = {
  user: { select: { id: true, name: true, email: true, role: true, isActive: true } },
  createdBy: { select: { id: true, name: true, role: true } },
  reviewedBy: { select: { id: true, name: true, role: true } },
};

async function getPrivacyNotice() {
  const [version, retentionYears] = await Promise.all([
    getConfigValue("privacy.notice_version"),
    getConfigNumber("privacy.retention_years", 7),
  ]);

  return {
    demoDisclaimer: "DEMO — not a real insurer, test payments only. Draft notice for legal review.",
    version: version || "1.0",
    retentionYears,
    effectiveDate: "2026-12-28",
    dataController: "ShieldGuard Insurance Demo Platform (Non-Commercial Sandbox)",
    purposes: CONSENT_PURPOSES,
    retentionPolicy: [
      `Policies, endorsements, claims, payment receipts, reconciliation logs, and audit logs are retained for at least ${retentionYears} years for regulatory, tax, and dispute-resolution purposes (verify exact periods under DPDP Act 2023 & IRDAI rules).`,
      "Identity verification stores only a masked document identifier plus a keyed HMAC digest — raw PAN/Aadhaar numbers are never stored or logged.",
      "Erasure requests anonymize non-essential profile/contact fields and withdraw marketing consents while keeping legally required financial, policy, claim, and append-only audit records.",
    ],
    rights: [
      "View and update optional consent preferences at any time.",
      "Export a JSON copy of your account, policy, claim, payment, and masked KYC data.",
      "Submit an erasure request reviewed independently by an Administrator.",
      "Raise a privacy grievance via the Grievances desk if you have concerns.",
    ],
  };
}

async function listMyConsents(user) {
  const version = (await getConfigValue("privacy.notice_version")) || "1.0";
  const rows = await prisma.consentRecord.findMany({
    where: { userId: user.id, policyVersion: version },
    orderBy: { purpose: "asc" },
  });
  const byPurpose = new Map(rows.map((r) => [r.purpose, r]));

  return {
    policyVersion: version,
    items: CONSENT_PURPOSES.map((def) => {
      const saved = byPurpose.get(def.purpose);
      return {
        purpose: def.purpose,
        label: def.label,
        mandatory: def.mandatory,
        granted: def.mandatory ? true : saved ? saved.granted : false,
        grantedAt: saved?.grantedAt || null,
        revokedAt: saved?.revokedAt || null,
      };
    }),
  };
}

async function updateMyConsent(actor, data, context = {}) {
  const def = CONSENT_PURPOSES.find((p) => p.purpose === data.purpose);
  if (!def) throw new BadRequestError(`Unknown consent purpose '${data.purpose}'`);
  if (def.mandatory && !data.granted) {
    throw new BadRequestError("Essential servicing consent cannot be revoked while your account is active");
  }

  const version = (await getConfigValue("privacy.notice_version")) || "1.0";
  const now = new Date();
  const customer = await prisma.customer.findUnique({
    where: { userId: actor.id },
    select: { id: true },
  });

  await prisma.$transaction(async (tx) => {
    await tx.consentRecord.upsert({
      where: {
        userId_purpose_policyVersion: {
          userId: actor.id,
          purpose: data.purpose,
          policyVersion: version,
        },
      },
      update: {
        granted: data.granted,
        grantedAt: data.granted ? now : undefined,
        revokedAt: data.granted ? null : now,
      },
      create: {
        userId: actor.id,
        customerId: customer?.id || null,
        purpose: data.purpose,
        policyVersion: version,
        granted: data.granted,
        grantedAt: now,
        revokedAt: data.granted ? null : now,
      },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: data.granted ? "CONSENT_GRANTED" : "CONSENT_REVOKED",
        entityType: "ConsentRecord",
        metadata: { purpose: data.purpose, policyVersion: version },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return listMyConsents(actor);
}

async function exportMyData(actor, context = {}) {
  const user = await prisma.user.findUnique({
    where: { id: actor.id },
    select: { id: true, name: true, email: true, role: true, isActive: true, createdAt: true, lastLoginAt: true },
  });
  if (!user) throw new NotFoundError("User not found");

  const customer = await prisma.customer.findUnique({
    where: { userId: actor.id },
    include: {
      kycRecord: {
        select: { documentType: true, documentNumberMasked: true, status: true, verifiedAt: true },
      },
      policies: {
        orderBy: { createdAt: "desc" },
        select: {
          policyNumber: true,
          policyType: true,
          status: true,
          coverageAmount: true,
          premiumAmount: true,
          gstRateBps: true,
          gstAmount: true,
          ncbPercent: true,
          startDate: true,
          endDate: true,
          claims: {
            select: {
              claimNumber: true,
              status: true,
              claimAmount: true,
              approvedAmount: true,
              netApprovedAmount: true,
              incidentDate: true,
              submissionDate: true,
            },
          },
          premiumPayments: {
            select: {
              receiptNumber: true,
              billingPeriod: true,
              amount: true,
              paymentStatus: true,
              paymentMethod: true,
              paymentDate: true,
            },
          },
          nominees: {
            select: { name: true, relationship: true, dob: true, sharePercent: true },
          },
        },
      },
      grievances: {
        select: { ticketNumber: true, category: true, status: true, subject: true, createdAt: true },
      },
    },
  });

  const consents = await prisma.consentRecord.findMany({
    where: { userId: actor.id },
    select: { purpose: true, policyVersion: true, granted: true, grantedAt: true, revokedAt: true },
  });

  const retentionYears = await getConfigNumber("privacy.retention_years", 7);

  await prisma.$transaction(async (tx) => {
    const reqRow = await tx.privacyRequest.create({
      data: {
        requestNumber: generateReference("PRV"),
        userId: actor.id,
        customerId: customer?.id || null,
        requestType: "EXPORT",
        status: "COMPLETED",
        createdById: actor.id,
        completedAt: new Date(),
        retainedSummary: { retentionYears },
      },
      select: { id: true, requestNumber: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "PRIVACY_DATA_EXPORTED",
        entityType: "PrivacyRequest",
        entityId: reqRow.id,
        metadata: { requestNumber: reqRow.requestNumber },
        ipAddress: context.ipAddress,
      },
      tx
    );
  });

  return {
    exportedAt: new Date().toISOString(),
    demoDisclaimer: "DEMO — masked export only; no secrets, passwords, or raw KYC numbers included.",
    retentionYears,
    account: user,
    profile: customer
      ? {
          phone: customer.phone,
          dob: customer.dob,
          address: customer.address,
          emergencyContact: customer.emergencyContact,
          isAnonymized: customer.isAnonymized,
          kyc: customer.kycRecord || null,
        }
      : null,
    consents,
    policies: (customer?.policies || []).map((p) => ({
      ...p,
      coverageAmount: toNumber(p.coverageAmount),
      premiumAmount: toNumber(p.premiumAmount),
      gstAmount: toNumber(p.gstAmount),
      claims: p.claims.map((c) => ({
        ...c,
        claimAmount: toNumber(c.claimAmount),
        approvedAmount: c.approvedAmount !== null ? toNumber(c.approvedAmount) : null,
        netApprovedAmount: c.netApprovedAmount !== null ? toNumber(c.netApprovedAmount) : null,
      })),
      premiumPayments: p.premiumPayments.map((pay) => ({
        ...pay,
        amount: toNumber(pay.amount),
      })),
    })),
    grievances: customer?.grievances || [],
  };
}

async function createErasureRequest(actor, data, context = {}) {
  const openExisting = await prisma.privacyRequest.findFirst({
    where: {
      userId: actor.id,
      requestType: "ERASURE",
      status: { in: ["PENDING", "IN_REVIEW"] },
    },
    select: { requestNumber: true },
  });
  if (openExisting) {
    throw new ConflictError(`Erasure request ${openExisting.requestNumber} is already pending review`);
  }

  const customer = await prisma.customer.findUnique({
    where: { userId: actor.id },
    select: { id: true },
  });

  const createdId = await prisma.$transaction(async (tx) => {
    const created = await tx.privacyRequest.create({
      data: {
        requestNumber: generateReference("PRV"),
        userId: actor.id,
        customerId: customer?.id || null,
        requestType: "ERASURE",
        status: "PENDING",
        reason: data.reason,
        createdById: actor.id,
      },
      select: { id: true, requestNumber: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "PRIVACY_ERASURE_REQUESTED",
        entityType: "PrivacyRequest",
        entityId: created.id,
        metadata: { requestNumber: created.requestNumber },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created.id;
  });

  return prisma.privacyRequest.findUnique({ where: { id: createdId }, include: PRIVACY_REQUEST_INCLUDE });
}

async function listMyPrivacyRequests(user) {
  return prisma.privacyRequest.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: PRIVACY_REQUEST_INCLUDE,
  });
}

async function listAllPrivacyRequests(query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};
  if (query.status) where.status = query.status;
  if (query.requestType) where.requestType = query.requestType;

  const [rows, total] = await Promise.all([
    prisma.privacyRequest.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: PRIVACY_REQUEST_INCLUDE,
    }),
    prisma.privacyRequest.count({ where }),
  ]);
  return buildPaginatedResponse(rows, total, page, limit);
}

async function reviewPrivacyRequest(actor, id, data, context = {}) {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.privacyRequest.findUnique({
      where: { id },
      select: {
        id: true,
        requestNumber: true,
        userId: true,
        customerId: true,
        requestType: true,
        status: true,
        createdById: true,
      },
    });
    if (!existing) throw new NotFoundError("Privacy request not found");
    if (existing.requestType !== "ERASURE") {
      throw new BadRequestError("Only ERASURE requests require review");
    }
    if (!["PENDING", "IN_REVIEW"].includes(existing.status)) {
      throw new BadRequestError(`Request in status '${existing.status}' cannot be reviewed`);
    }

    assertNotSelfApproval(actor.id, existing.createdById, "your own erasure request");

    const now = new Date();
    let retainedSummary = null;

    if (data.status === "PARTIALLY_COMPLETED") {
      const retentionYears = await getConfigNumber("privacy.retention_years", 7, tx);
      const targetUser = await tx.user.findUnique({
        where: { id: existing.userId },
        select: { id: true, role: true },
      });
      if (!targetUser) throw new NotFoundError("Target user not found");
      if (targetUser.role === "ADMIN") {
        throw new BadRequestError("Administrator accounts cannot be erased through the customer privacy workflow");
      }

      // Retain legally required financial, policy, claim, masked KYC & audit records (NO cascade delete!).
      const policiesCount = existing.customerId ? await tx.policy.count({ where: { customerId: existing.customerId } }) : 0;
      const claimsCount = existing.customerId ? await tx.claim.count({ where: { policy: { customerId: existing.customerId } } }) : 0;
      const paymentsCount = existing.customerId ? await tx.premiumPayment.count({ where: { policy: { customerId: existing.customerId } } }) : 0;
      const auditCount = await tx.auditLog.count({ where: { actorId: existing.userId } });

      // Anonymize non-retained profile fields and revoke sessions/optional consents.
      const anonTag = `erased-${existing.userId}@anonymized.invalid`;
      await tx.user.update({
        where: { id: existing.userId },
        data: {
          name: `Anonymized User #${existing.userId}`,
          email: anonTag,
          isActive: false,
        },
        select: { id: true },
      });
      await bumpPasswordVersion(existing.userId, tx);

      if (existing.customerId) {
        await tx.customer.update({
          where: { id: existing.customerId },
          data: {
            phone: "REDACTED",
            address: "REDACTED — anonymized per privacy request",
            emergencyContact: null,
            nationalId: null,
            nationalIdEnc: null,
            nationalIdMasked: null,
            bankAccountEnc: null,
            bankAccountMasked: null,
            bankIfsc: null,
            bankAccountHolder: null,
            isAnonymized: true,
            anonymizedAt: now,
          },
          select: { id: true },
        });
      }

      await tx.consentRecord.updateMany({
        where: { userId: existing.userId, purpose: { not: "SERVICE_ESSENTIAL" } },
        data: { granted: false, revokedAt: now },
      });

      // Retain statutory/evidential documents; soft-delete non-statutory personal files (OTHER, unlinked, no legal hold).
      let retainedDocumentsCount = 0;
      let removedDocumentsCount = 0;
      if (existing.customerId) {
        const docs = await tx.document.findMany({
          where: { customerId: existing.customerId, deletedAt: null },
          select: {
            id: true,
            category: true,
            claimId: true,
            legalHold: true,
            _count: {
              select: {
                kycLinks: true,
                claimDocRequests: true,
                paymentProofLinks: true,
              },
            },
          },
        });
        const toSoftDelete = [];
        for (const d of docs) {
          const isStatutory =
            d.legalHold ||
            d.claimId !== null ||
            ["KYC", "POLICY", "CLAIM", "PAYMENT"].includes(d.category) ||
            d._count.kycLinks > 0 ||
            d._count.claimDocRequests > 0 ||
            d._count.paymentProofLinks > 0;
          if (isStatutory) {
            retainedDocumentsCount += 1;
          } else {
            toSoftDelete.push(d.id);
          }
        }
        if (toSoftDelete.length > 0) {
          await tx.document.updateMany({
            where: { id: { in: toSoftDelete } },
            data: { deletedAt: now, deletedById: actor.id, deletedReason: "PRIVACY_ERASURE" },
          });
          removedDocumentsCount = toSoftDelete.length;
        }
      }

      retainedSummary = {
        retentionYears,
        basis: "Financial, policy, claim, and audit records retained per statutory retention schedule (for legal review).",
        retainedCounts: {
          policies: policiesCount,
          claims: claimsCount,
          payments: paymentsCount,
          auditLogs: auditCount,
          statutoryDocuments: retainedDocumentsCount,
        },
        removedCounts: {
          nonStatutoryDocumentsSoftDeleted: removedDocumentsCount,
        },
        anonymizedFields: ["user.name", "user.email", "customer.phone", "customer.address", "customer.emergencyContact", "customer.nationalId"],
      };
    }

    await tx.privacyRequest.update({
      where: { id },
      data: {
        status: data.status,
        reviewedById: actor.id,
        reviewedAt: now,
        reviewNotes: data.reviewNotes,
        retainedSummary: retainedSummary || undefined,
        completedAt: data.status === "PARTIALLY_COMPLETED" || data.status === "REJECTED" ? now : null,
      },
      select: { id: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: `PRIVACY_ERASURE_${data.status}`,
        entityType: "PrivacyRequest",
        entityId: id,
        metadata: {
          requestNumber: existing.requestNumber,
          targetUserId: existing.userId,
          retainedSummary,
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (data.status === "REJECTED" || data.status === "IN_REVIEW") {
      await createNotification(
        {
          userId: existing.userId,
          type: "PRIVACY_UPDATED",
          title: `Privacy Request ${existing.requestNumber}: ${data.status}`,
          message: data.reviewNotes,
          entityType: "PrivacyRequest",
          entityId: id,
        },
        tx
      );
    }
  });

  return prisma.privacyRequest.findUnique({ where: { id }, include: PRIVACY_REQUEST_INCLUDE });
}

module.exports = {
  CONSENT_PURPOSES,
  getPrivacyNotice,
  listMyConsents,
  updateMyConsent,
  exportMyData,
  createErasureRequest,
  listMyPrivacyRequests,
  listAllPrivacyRequests,
  reviewPrivacyRequest,
};
