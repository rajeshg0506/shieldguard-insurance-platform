const { z } = require("zod");
const { nonNegativeMoneySchema, paginationQuerySchema, positiveMoneySchema } = require("./common.validator");

const billingCycleEnum = z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]);
const quoteStatusEnum = z.enum(["ACTIVE", "EXPIRED", "CONVERTED"]);

const listQuotesQuerySchema = paginationQuerySchema.extend({
  status: quoteStatusEnum.optional(),
});

// Strict schema: client can NEVER supply a price, tax, discount amount, or premium.
const createQuoteSchema = z
  .object({
    planId: z.coerce.number().int().positive(),
    customerId: z.coerce.number().int().positive().optional().nullable(),
    coverageAmount: positiveMoneySchema,
    age: z.coerce.number().int().min(18).max(95).default(32),
    billingCycle: billingCycleEnum.default("ANNUAL"),
    durationMonths: z.coerce.number().int().min(1).max(120).default(12),
    deductible: nonNegativeMoneySchema.optional(),
    addOnCodes: z.array(z.string().trim().toUpperCase().min(2).max(40)).max(6).optional(),
    noClaimBonusBps: z.coerce.number().int().min(0).max(5000).optional(),
  })
  .strict();

const listAddOnsQuerySchema = z.object({
  policyType: z.string().trim().max(80).optional(),
});

module.exports = {
  listQuotesQuerySchema,
  createQuoteSchema,
  listAddOnsQuerySchema,
};
