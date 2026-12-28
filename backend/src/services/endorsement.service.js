const prisma = require("../config/prisma");
const { BadRequestError, ConflictError, NotFoundError } = require("../utils/errors");
const { assertCustomerAccess } = require("../utils/access");
const { assertNotSelfApproval } = require("../auth/permissions");
const { generateReference } = require("../utils/generators");
const { formatMinorUnits, toMinorUnits, toNumber } = require("../utils/money");
const { parsePagination, buildPaginatedResponse } = require("../utils/pagination");
const { lockPolicyRow } = require("../utils/lock");
const { recordAudit } = require("./audit.service");
const { createNotification } = require("./notification.service");
const { computePricingExact, getGstRateBpsForPlan } = require("./pricing.service");
const { computeUsedCoverageUnits } = require("./claim.service");

const FINANCIAL_TYPES = new Set(["COVERAGE_CHANGE", "ADD_ON_CHANGE"]);

const ENDORSEMENT_INCLUDE = {
  policy: {
    select: {
      id: true,
      policyNumber: true,
      policyType: true,
      status: true,
      coverageAmount: true,
      premiumAmount: true,
      customer: { include: { user: { select: { id: true, name: true, email: true } } } },
    },
  },
  createdBy: { select: { id: true, name: true, role: true } },
  reviewedBy: { select: { id: true, name: true, role: true } },
};

function serializeEndorsement(row) {
  if (!row) return row;
  return {
    ...row,
    premiumDelta: toNumber(row.premiumDelta),
    gstDelta: toNumber(row.gstDelta),
    totalDelta: toNumber(row.totalDelta),
    creditDue: toNumber(row.creditDue || 0),
    policy: row.policy
      ? {
          ...row.policy,
          coverageAmount: toNumber(row.policy.coverageAmount),
          premiumAmount: toNumber(row.policy.premiumAmount),
        }
      : undefined,
  };
}

function estimateMonthsRemaining(policy) {
  const now = new Date();
  const start = new Date(policy.startDate);
  const end = new Date(policy.endDate);
  const base = now > start ? now : start;
  if (end <= base) return 0;
  const totalMs = Math.max(1, end.getTime() - start.getTime());
  const remMs = end.getTime() - base.getTime();
  const totalMonths = Math.max(
    1,
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth())
  );
  return Math.max(1, Math.min(totalMonths, Math.round((remMs / totalMs) * totalMonths)));
}

async function listEndorsements(user, query = {}) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const where = {};
  if (user.role === "CUSTOMER") {
    where.policy = { customer: { userId: user.id } };
  } else if (user.role === "AGENT") {
    where.policy = { customer: { agentId: user.id } };
  }
  if (query.status) where.status = query.status;
  if (query.policyId) where.policyId = Number(query.policyId);

  const [rows, total] = await Promise.all([
    prisma.endorsementRequest.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: ENDORSEMENT_INCLUDE,
    }),
    prisma.endorsementRequest.count({ where }),
  ]);

  return buildPaginatedResponse(rows.map(serializeEndorsement), total, page, limit);
}

async function createEndorsementRequest(actor, data, context = {}) {
  const isFinancial = FINANCIAL_TYPES.has(data.endorsementType);

  const createdId = await prisma.$transaction(async (tx) => {
    await lockPolicyRow(tx, data.policyId);
    const policy = await tx.policy.findUnique({
      where: { id: data.policyId },
      select: {
        id: true,
        policyNumber: true,
        policyType: true,
        status: true,
        customerId: true,
        planId: true,
        coverageAmount: true,
        premiumAmount: true,
        netPremium: true,
        gstRateBps: true,
        gstAmount: true,
        deductible: true,
        billingCycle: true,
        startDate: true,
        endDate: true,
        notes: true,
        ncbPercent: true,
        pricingBreakdown: true,
      },
    });
    if (!policy) throw new NotFoundError("Policy not found");

    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: {
        id: true,
        userId: true,
        agentId: true,
        phone: true,
        dob: true,
        address: true,
        emergencyContact: true,
      },
    });
    assertCustomerAccess(actor, customer);

    if (policy.status !== "ACTIVE") {
      throw new BadRequestError(
        `Endorsements require an ACTIVE policy (current status: ${policy.status})`
      );
    }

    const openSameType = await tx.endorsementRequest.findFirst({
      where: {
        policyId: policy.id,
        endorsementType: data.endorsementType,
        status: "PENDING",
      },
      select: { id: true, requestNumber: true },
    });
    if (openSameType) {
      throw new ConflictError(
        `An open ${data.endorsementType} endorsement (${openSameType.requestNumber}) is already pending review`
      );
    }

    const currentNominees = await tx.policyNominee.findMany({
      where: { policyId: policy.id },
      orderBy: { id: "asc" },
      select: { name: true, relationship: true, dob: true, sharePercent: true, guardianName: true, phone: true },
    });

    const currentSnapshot = {
      address: customer.address,
      phone: customer.phone,
      emergencyContact: customer.emergencyContact,
      notes: policy.notes,
      coverageAmount: toNumber(policy.coverageAmount),
      premiumAmount: toNumber(policy.premiumAmount),
      gstAmount: toNumber(policy.gstAmount),
      nominees: currentNominees.map((n) => ({
        ...n,
        dob: n.dob.toISOString().slice(0, 10),
      })),
    };

    // Server-side financial delta computation (NEVER accepts client-sent price/delta).
    let premiumDeltaUnits = 0n;
    let gstDeltaUnits = 0n;
    let totalDeltaUnits = 0n;
    let adjustmentType = null;
    let creditDueUnits = 0n;

    if (isFinancial) {
      if (data.endorsementType === "COVERAGE_CHANGE") {
        const claims = await tx.claim.findMany({
          where: { policyId: policy.id },
          select: { id: true, status: true, claimAmount: true, approvedAmount: true },
        });
        const usedUnits = computeUsedCoverageUnits(claims);
        const requestedUnits = toMinorUnits(data.requestedChanges.coverageAmount);
        if (requestedUnits < usedUnits) {
          throw new BadRequestError(
            `Cannot reduce coverage to INR ${formatMinorUnits(requestedUnits)} — below total approved and open claims (INR ${formatMinorUnits(usedUnits)})`,
            null,
            "COVERAGE_BELOW_CLAIMS"
          );
        }
      }

      if (!policy.planId) {
        throw new BadRequestError(
          "Financial endorsements require a plan-linked policy for server-side repricing"
        );
      }
      const plan = await tx.policyPlan.findUnique({ where: { id: policy.planId } });
      if (!plan) throw new NotFoundError("Linked policy plan not found");
      const gstInfo = await getGstRateBpsForPlan(plan, tx);

      const remMonths = estimateMonthsRemaining(policy);
      if (remMonths <= 0) {
        throw new BadRequestError("Policy term has ended; submit a renewal instead");
      }

      const ageYears = Math.max(
        18,
        Math.min(
          99,
          Math.floor((Date.now() - new Date(customer.dob).getTime()) / (365.25 * 24 * 60 * 60 * 1000))
        )
      );

      const existingAddOns = Array.isArray(policy.pricingBreakdown?.addOns)
        ? policy.pricingBreakdown.addOns.map((a) => a.code).filter(Boolean)
        : [];
      const nextCoverage =
        data.endorsementType === "COVERAGE_CHANGE"
          ? data.requestedChanges.coverageAmount
          : toNumber(policy.coverageAmount);
      const nextAddOns =
        data.endorsementType === "ADD_ON_CHANGE"
          ? data.requestedChanges.addOnCodes
          : existingAddOns;

      const currentPriced = computePricingExact(
        plan,
        {
          coverageAmount: toNumber(policy.coverageAmount),
          deductible: toNumber(policy.deductible),
          age: ageYears,
          billingCycle: policy.billingCycle,
          durationMonths: remMonths,
          addOnCodes: existingAddOns,
          noClaimBonusBps: (policy.ncbPercent || 0) * 100,
        },
        gstInfo
      );

      const nextPriced = computePricingExact(
        plan,
        {
          coverageAmount: nextCoverage,
          deductible: toNumber(policy.deductible),
          age: ageYears,
          billingCycle: policy.billingCycle,
          durationMonths: remMonths,
          addOnCodes: nextAddOns,
          noClaimBonusBps: (policy.ncbPercent || 0) * 100,
        },
        gstInfo
      );

      premiumDeltaUnits =
        toMinorUnits(nextPriced.exact.taxableAmount) - toMinorUnits(currentPriced.exact.taxableAmount);
      gstDeltaUnits =
        toMinorUnits(nextPriced.exact.gstAmount) - toMinorUnits(currentPriced.exact.gstAmount);
      totalDeltaUnits =
        toMinorUnits(nextPriced.exact.totalTermPremium) - toMinorUnits(currentPriced.exact.totalTermPremium);

      if (totalDeltaUnits > 0n) {
        adjustmentType = "ADDITIONAL_PREMIUM";
      } else if (totalDeltaUnits < 0n) {
        adjustmentType = "REFUND_CREDIT_PENDING_FINANCE";
        creditDueUnits = -totalDeltaUnits;
      } else {
        adjustmentType = "NO_FINANCIAL_CHANGE";
      }
    }

    const created = await tx.endorsementRequest.create({
      data: {
        requestNumber: generateReference("END"),
        policyId: policy.id,
        createdById: actor.id,
        endorsementType: data.endorsementType,
        isFinancial,
        currentSnapshot,
        requestedChanges: data.requestedChanges,
        reason: data.reason,
        premiumDelta: formatMinorUnits(premiumDeltaUnits),
        gstDelta: formatMinorUnits(gstDeltaUnits),
        totalDelta: formatMinorUnits(totalDeltaUnits),
        adjustmentType,
        creditDue: formatMinorUnits(creditDueUnits),
        status: "PENDING",
      },
      select: { id: true, requestNumber: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "ENDORSEMENT_REQUESTED",
        entityType: "EndorsementRequest",
        entityId: created.id,
        metadata: {
          requestNumber: created.requestNumber,
          policyNumber: policy.policyNumber,
          endorsementType: data.endorsementType,
          isFinancial,
          totalDelta: formatMinorUnits(totalDeltaUnits),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    return created.id;
  });

  const hydrated = await prisma.endorsementRequest.findUnique({
    where: { id: createdId },
    include: ENDORSEMENT_INCLUDE,
  });
  return serializeEndorsement(hydrated);
}

async function reviewEndorsement(actor, id, data, context = {}) {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.endorsementRequest.findUnique({
      where: { id },
      select: {
        id: true,
        requestNumber: true,
        policyId: true,
        createdById: true,
        endorsementType: true,
        isFinancial: true,
        requestedChanges: true,
        premiumDelta: true,
        gstDelta: true,
        totalDelta: true,
        adjustmentType: true,
        creditDue: true,
        status: true,
      },
    });
    if (!existing) throw new NotFoundError("Endorsement request not found");
    if (existing.status !== "PENDING") {
      throw new BadRequestError(`Endorsement in status '${existing.status}' cannot be reviewed`);
    }

    // Maker-checker: reviewer must be a different person than creator.
    assertNotSelfApproval(actor.id, existing.createdById, "an endorsement request you created");

    await lockPolicyRow(tx, existing.policyId);
    const policy = await tx.policy.findUnique({
      where: { id: existing.policyId },
      select: {
        id: true,
        policyNumber: true,
        customerId: true,
        status: true,
        coverageAmount: true,
        premiumAmount: true,
        netPremium: true,
        gstAmount: true,
        notes: true,
        endDate: true,
        pricingBreakdown: true,
      },
    });
    if (!policy) throw new NotFoundError("Linked policy not found");

    const now = new Date();
    const changes = existing.requestedChanges || {};

    if (data.status === "APPROVED") {
      if (policy.status !== "ACTIVE") {
        throw new BadRequestError(`Cannot apply endorsement to policy in status '${policy.status}'`);
      }

      if (existing.endorsementType === "ADDRESS_CHANGE") {
        await tx.customer.update({
          where: { id: policy.customerId },
          data: { address: changes.address },
          select: { id: true },
        });
      } else if (existing.endorsementType === "PHONE_CHANGE") {
        await tx.customer.update({
          where: { id: policy.customerId },
          data: { phone: changes.phone },
          select: { id: true },
        });
      } else if (existing.endorsementType === "EMERGENCY_CONTACT_CHANGE") {
        await tx.customer.update({
          where: { id: policy.customerId },
          data: { emergencyContact: changes.emergencyContact },
          select: { id: true },
        });
      } else if (existing.endorsementType === "CORRECTION" && changes.notes) {
        await tx.policy.update({
          where: { id: policy.id },
          data: { notes: changes.notes },
          select: { id: true },
        });
      } else if (existing.endorsementType === "NOMINEE_CHANGE" && Array.isArray(changes.nominees)) {
        await tx.policyNominee.deleteMany({ where: { policyId: policy.id } });
        await tx.policyNominee.createMany({
          data: changes.nominees.map((n) => ({
            policyId: policy.id,
            name: n.name,
            relationship: n.relationship,
            dob: new Date(n.dob),
            sharePercent: Number(n.sharePercent),
            guardianName: n.guardianName || null,
            phone: n.phone || null,
          })),
        });
      } else if (existing.endorsementType === "COVERAGE_CHANGE" || existing.endorsementType === "ADD_ON_CHANGE") {
        // Re-verify coverage floor inside approval transaction in case claims arrived after submission.
        if (existing.endorsementType === "COVERAGE_CHANGE" && changes.coverageAmount !== undefined) {
          const claims = await tx.claim.findMany({
            where: { policyId: policy.id },
            select: { id: true, status: true, claimAmount: true, approvedAmount: true },
          });
          const usedUnits = computeUsedCoverageUnits(claims);
          const requestedUnits = toMinorUnits(changes.coverageAmount);
          if (requestedUnits < usedUnits) {
            throw new BadRequestError(
              `Cannot approve reduction to INR ${formatMinorUnits(requestedUnits)} — below total approved and open claims (INR ${formatMinorUnits(usedUnits)})`,
              null,
              "COVERAGE_BELOW_CLAIMS"
            );
          }
        }

        const nextNetUnits = toMinorUnits(policy.netPremium ?? policy.premiumAmount) + toMinorUnits(existing.premiumDelta);
        const nextGstUnits = toMinorUnits(policy.gstAmount || 0) + toMinorUnits(existing.gstDelta);
        const nextTotalUnits = toMinorUnits(policy.premiumAmount) + toMinorUnits(existing.totalDelta);

        const safeNetUnits = nextNetUnits > 0n ? nextNetUnits : 0n;
        const safeGstUnits = nextGstUnits > 0n ? nextGstUnits : 0n;
        const safeTotalUnits = nextTotalUnits > 0n ? nextTotalUnits : 0n;

        const policyUpdate = {
          netPremium: formatMinorUnits(safeNetUnits),
          gstAmount: formatMinorUnits(safeGstUnits),
          premiumAmount: formatMinorUnits(safeTotalUnits),
        };
        if (existing.endorsementType === "COVERAGE_CHANGE" && changes.coverageAmount !== undefined) {
          policyUpdate.coverageAmount = formatMinorUnits(toMinorUnits(changes.coverageAmount));
        }
        await tx.policy.update({
          where: { id: policy.id },
          data: policyUpdate,
          select: { id: true },
        });

        // Positive delta: append traceable adjustment installment due in 15 days.
        // Negative delta: NEVER silently discard; record credit due for Finance refund/adjustment.
        const totalDeltaUnits = toMinorUnits(existing.totalDelta);
        if (totalDeltaUnits > 0n) {
          const lastInst = await tx.premiumSchedule.findFirst({
            where: { policyId: policy.id },
            orderBy: { installmentNo: "desc" },
            select: { installmentNo: true },
          });
          const nextNo = (lastInst?.installmentNo || 0) + 1;
          await tx.premiumSchedule.create({
            data: {
              policyId: policy.id,
              installmentNo: nextNo,
              billingPeriod: `END-${existing.requestNumber}`,
              dueDate: now,
              graceUntil: new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000),
              amount: formatMinorUnits(totalDeltaUnits),
              gstAmount: formatMinorUnits(toMinorUnits(existing.gstDelta) > 0n ? toMinorUnits(existing.gstDelta) : 0n),
              status: "DUE",
            },
            select: { id: true },
          });
        } else if (totalDeltaUnits < 0n) {
          await recordAudit(
            {
              actorId: actor.id,
              action: "ENDORSEMENT_CREDIT_RECORDED",
              entityType: "EndorsementRequest",
              entityId: id,
              metadata: {
                requestNumber: existing.requestNumber,
                policyNumber: policy.policyNumber,
                adjustmentType: "REFUND_CREDIT_PENDING_FINANCE",
                creditDue: formatMinorUnits(-totalDeltaUnits),
              },
              ipAddress: context.ipAddress,
            },
            tx
          );
        }
      }
    }

    await tx.endorsementRequest.update({
      where: { id },
      data: {
        status: data.status,
        reviewedById: actor.id,
        reviewedAt: now,
        reviewNotes:
          data.reviewNotes ||
          (toMinorUnits(existing.totalDelta) < 0n
            ? `Negative adjustment: credit of INR ${formatMinorUnits(-toMinorUnits(existing.totalDelta))} recorded for Finance review.`
            : null),
        appliedAt: data.status === "APPROVED" ? now : null,
      },
      select: { id: true },
    });

    const customer = await tx.customer.findUnique({
      where: { id: policy.customerId },
      select: { userId: true },
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: data.status === "APPROVED" ? "ENDORSEMENT_APPROVED" : "ENDORSEMENT_REJECTED",
        entityType: "EndorsementRequest",
        entityId: id,
        metadata: {
          requestNumber: existing.requestNumber,
          policyNumber: policy.policyNumber,
          endorsementType: existing.endorsementType,
          totalDelta: formatMinorUnits(toMinorUnits(existing.totalDelta)),
        },
        ipAddress: context.ipAddress,
      },
      tx
    );

    if (customer?.userId) {
      await createNotification(
        {
          userId: customer.userId,
          type: "ENDORSEMENT_UPDATED",
          title: `Endorsement ${data.status === "APPROVED" ? "Approved" : "Rejected"}`,
          message:
            data.status === "APPROVED"
              ? `Endorsement ${existing.requestNumber} (${existing.endorsementType}) on policy ${policy.policyNumber} has been applied.`
              : `Endorsement ${existing.requestNumber} was rejected: ${data.reviewNotes}`,
          entityType: "Policy",
          entityId: policy.id,
        },
        tx
      );
    }
  });

  const hydrated = await prisma.endorsementRequest.findUnique({
    where: { id },
    include: ENDORSEMENT_INCLUDE,
  });
  return serializeEndorsement(hydrated);
}

module.exports = {
  listEndorsements,
  createEndorsementRequest,
  reviewEndorsement,
};
