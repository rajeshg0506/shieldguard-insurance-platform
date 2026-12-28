const { z } = require("zod");
const {
  dateInputSchema,
  nonNegativeMoneySchema,
  paginationQuerySchema,
  positiveMoneySchema,
} = require("./common.validator");

const policyStatusEnum = z.enum(["ACTIVE", "EXPIRED", "CANCELLED"]);
const billingCycleEnum = z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]);

const listPoliciesQuerySchema = paginationQuerySchema.extend({
  status: policyStatusEnum.optional(),
  policyType: z.string().trim().max(80).optional(),
  customerId: z.coerce.number().int().positive().optional(),
  expiringDays: z.coerce.number().int().min(1).max(365).optional(),
});

const createPolicySchema = z
  .object({
    customerId: z.coerce.number().int().positive(),
    planId: z.coerce.number().int().positive().optional().nullable(),
    policyType: z.string().trim().min(2).max(80),
    premiumAmount: positiveMoneySchema,
    coverageAmount: positiveMoneySchema,
    deductible: nonNegativeMoneySchema.default(0),
    billingCycle: billingCycleEnum.default("ANNUAL"),
    startDate: dateInputSchema,
    endDate: dateInputSchema,
    notes: z.string().trim().max(1000).optional().nullable(),
  })
  .strict()
  .refine((data) => data.endDate > data.startDate, {
    message: "End date must be after start date",
    path: ["endDate"],
  })
  .refine((data) => data.deductible < data.coverageAmount, {
    message: "Deductible must be less than coverage amount",
    path: ["deductible"],
  });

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
  cancelPolicySchema,
  expiringQuerySchema,
};
