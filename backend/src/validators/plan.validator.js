const { z } = require("zod");
const { nonNegativeMoneySchema, positiveMoneySchema } = require("./common.validator");

const billingCycleEnum = z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]);

const listPlansQuerySchema = z.object({
  policyType: z.string().trim().max(80).optional(),
  includeInactive: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

const createPlanSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .min(2)
      .max(40)
      .regex(/^[A-Z0-9_-]+$/, "Code may only contain uppercase letters, numbers, hyphens, and underscores"),
    name: z.string().trim().min(2).max(120),
    policyType: z.string().trim().min(2).max(80),
    description: z.string().trim().min(5).max(1000),
    baseAnnualRate: positiveMoneySchema,
    minCoverage: positiveMoneySchema,
    maxCoverage: positiveMoneySchema,
    defaultDeductible: nonNegativeMoneySchema.default(0),
    durationMonths: z.coerce.number().int().min(1).max(120).default(12),
    features: z.array(z.string().trim().min(1).max(160)).max(12).default([]),
    isActive: z.boolean().default(true),
  })
  .refine((d) => d.maxCoverage >= d.minCoverage, {
    message: "Max coverage must be greater than or equal to min coverage",
    path: ["maxCoverage"],
  });

const updatePlanSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    policyType: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().min(5).max(1000).optional(),
    baseAnnualRate: positiveMoneySchema.optional(),
    minCoverage: positiveMoneySchema.optional(),
    maxCoverage: positiveMoneySchema.optional(),
    defaultDeductible: nonNegativeMoneySchema.optional(),
    durationMonths: z.coerce.number().int().min(1).max(120).optional(),
    features: z.array(z.string().trim().min(1).max(160)).max(12).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

const quoteRequestSchema = z
  .object({
    planId: z.coerce.number().int().positive(),
    coverageAmount: positiveMoneySchema,
    age: z.coerce.number().int().min(18).max(95).default(32),
    billingCycle: billingCycleEnum.default("ANNUAL"),
    durationMonths: z.coerce.number().int().min(1).max(120).default(12),
    deductible: nonNegativeMoneySchema.optional(),
    addOnCodes: z.array(z.string().trim().toUpperCase().min(2).max(40)).max(6).optional(),
    noClaimBonusBps: z.coerce.number().int().min(0).max(5000).optional(),
  })
  .strict();

module.exports = {
  listPlansQuerySchema,
  createPlanSchema,
  updatePlanSchema,
  quoteRequestSchema,
};
