const { z } = require("zod");
const { paginationQuerySchema, positiveMoneySchema } = require("./common.validator");
const { nomineeItemSchema, refineNominees } = require("./nominee.validator");

const proposalStatusEnum = z.enum(["PENDING", "INFO_REQUESTED", "APPROVED", "REJECTED"]);
const billingCycleEnum = z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]);

const listProposalsQuerySchema = paginationQuerySchema.extend({
  status: proposalStatusEnum.optional(),
  customerId: z.coerce.number().int().positive().optional(),
});

const declarationsSchema = z
  .object({
    preExistingConditions: z.boolean().default(false),
    smoker: z.boolean().default(false),
    hospitalizedLast5Years: z.boolean().default(false),
    existingPoliciesCount: z.coerce.number().int().min(0).max(20).default(0),
    assetCondition: z.enum(["GOOD", "FAIR", "NEEDS_REPAIR", "NA"]).default("NA"),
    notes: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();

// Strict schema: client never sends premium/tax prices. Use quoteId for saved server quote.
const createProposalSchema = z
  .object({
    customerId: z.coerce.number().int().positive().optional(),
    quoteId: z.coerce.number().int().positive().optional().nullable(),
    planId: z.coerce.number().int().positive().optional().nullable(),
    policyType: z.string().trim().min(2).max(80).optional(),
    requestedCoverage: positiveMoneySchema.optional(),
    billingCycle: billingCycleEnum.default("ANNUAL"),
    declarations: declarationsSchema.optional().nullable(),
    nominees: z.array(nomineeItemSchema).max(6).optional(),
    notes: z.string().trim().max(1500).optional().nullable(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.quoteId) {
      if (!data.policyType) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["policyType"],
          message: "policyType is required when not converting a saved quote",
        });
      }
      if (!data.requestedCoverage) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["requestedCoverage"],
          message: "requestedCoverage is required when not converting a saved quote",
        });
      }
    }
    if (Array.isArray(data.nominees) && data.nominees.length > 0) {
      refineNominees(data.nominees, ctx, ["nominees"]);
    }
  });

const reviewProposalSchema = z
  .object({
    status: z.enum(["INFO_REQUESTED", "APPROVED", "REJECTED"]),
    reviewNotes: z.string().trim().max(1500).optional().nullable(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      (data.status === "REJECTED" || data.status === "INFO_REQUESTED") &&
      (!data.reviewNotes || data.reviewNotes.trim().length < 5)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reviewNotes"],
        message: "Review notes (at least 5 characters) are required for rejection or info requests",
      });
    }
  });

module.exports = {
  listProposalsQuerySchema,
  createProposalSchema,
  reviewProposalSchema,
  declarationsSchema,
};
