const { z } = require("zod");
const {
  dateInputSchema,
  paginationQuerySchema,
  positiveMoneySchema,
} = require("./common.validator");

const policyStatusEnum = z.enum(["PENDING_PAYMENT", "ACTIVE", "LAPSED", "EXPIRED", "CANCELLED"]);
const billingCycleEnum = z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]);

const listPoliciesQuerySchema = paginationQuerySchema.extend({
  status: policyStatusEnum.optional(),
  policyType: z.string().trim().max(80).optional(),
  customerId: z.coerce.number().int().positive().optional(),
  expiringDays: z.coerce.number().int().min(1).max(365).optional(),
});

// Controlled issuance: client supplies ONLY proposalId (+ optional startDate/notes).
// Customer, plan, coverage, deductible, GST, and premium come strictly from the approved proposal.
const createPolicySchema = z
  .object({
    proposalId: z.coerce.number().int().positive(),
    startDate: dateInputSchema.optional(),
    durationMonths: z.coerce.number().int().min(1).max(120).optional(),
    notes: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();

// Direct PATCH cannot alter status, dates, or financial terms.
const updatePolicySchema = z
  .object({
    notes: z.string().trim().max(1000).nullable(),
  })
  .strict();

const renewPolicySchema = z
  .object({
    durationMonths: z.coerce.number().int().min(1).max(120).default(12),
    premiumAmount: positiveMoneySchema.optional(),
    coverageAmount: positiveMoneySchema.optional(),
    billingCycle: billingCycleEnum.optional(),
    notes: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();

const revivePolicySchema = z
  .object({
    notes: z.string().trim().min(5, "Revival notes (at least 5 characters) are required").max(500),
  })
  .strict();

const cancelPolicySchema = z
  .object({
    reason: z.string().trim().min(5, "Cancellation reason must be at least 5 characters").max(500),
  })
  .strict();

const expiringQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

module.exports = {
  listPoliciesQuerySchema,
  createPolicySchema,
  updatePolicySchema,
  renewPolicySchema,
  revivePolicySchema,
  cancelPolicySchema,
  expiringQuerySchema,
};
