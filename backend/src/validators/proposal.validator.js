const { z } = require("zod");
const { paginationQuerySchema, positiveMoneySchema } = require("./common.validator");

const proposalStatusEnum = z.enum(["PENDING", "INFO_REQUESTED", "APPROVED", "REJECTED"]);
const billingCycleEnum = z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]);

const listProposalsQuerySchema = paginationQuerySchema.extend({
  status: proposalStatusEnum.optional(),
  customerId: z.coerce.number().int().positive().optional(),
});

const createProposalSchema = z
  .object({
    customerId: z.coerce.number().int().positive().optional(),
    planId: z.coerce.number().int().positive().optional().nullable(),
    policyType: z.string().trim().min(2).max(80),
    requestedCoverage: positiveMoneySchema,
    billingCycle: billingCycleEnum.default("ANNUAL"),
    notes: z.string().trim().max(1500).optional().nullable(),
  })
  .strict();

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
};
