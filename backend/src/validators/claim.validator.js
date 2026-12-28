const { z } = require("zod");
const {
  dateInputSchema,
  nonNegativeMoneySchema,
  paginationQuerySchema,
  positiveMoneySchema,
} = require("./common.validator");

const claimStatusEnum = z.enum([
  "PENDING",
  "INTIMATED",
  "DOCUMENTS_PENDING",
  "ASSESSMENT",
  "UNDER_REVIEW",
  "SECOND_APPROVAL_REQUIRED",
  "APPROVED",
  "PARTIALLY_APPROVED",
  "PAYOUT_PENDING",
  "PAID",
  "CLOSED",
  "REJECTED",
]);

const listClaimsQuerySchema = paginationQuerySchema.extend({
  status: claimStatusEnum.optional(),
  policyId: z.coerce.number().int().positive().optional(),
  customerId: z.coerce.number().int().positive().optional(),
});

const createClaimSchema = z
  .object({
    policyId: z.coerce.number().int().positive(),
    claimAmount: positiveMoneySchema,
    reason: z.string().trim().min(10, "Please describe the claim reason (min 10 characters)").max(2000),
    incidentDate: dateInputSchema.refine((d) => d <= new Date(), {
      message: "Incident date cannot be in the future",
    }),
  })
  .strict();

const reviewClaimSchema = z
  .object({
    status: z.enum([
      "UNDER_REVIEW",
      "DOCUMENTS_PENDING",
      "ASSESSMENT",
      "APPROVED",
      "PARTIALLY_APPROVED",
      "PAYOUT_PENDING",
      "REJECTED",
    ]),
    approvedAmount: nonNegativeMoneySchema.optional().nullable(),
    reviewNotes: z.string().trim().max(2000).optional().nullable(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      (data.status === "APPROVED" || data.status === "PARTIALLY_APPROVED") &&
      data.approvedAmount !== null &&
      data.approvedAmount !== undefined &&
      data.approvedAmount <= 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["approvedAmount"],
        message: "Approved amount must be greater than zero",
      });
    }
    if (
      (data.status === "REJECTED" || data.status === "PARTIALLY_APPROVED") &&
      (!data.reviewNotes || data.reviewNotes.trim().length < 5)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reviewNotes"],
        message: "Written reason (at least 5 characters) is required for rejection or partial approval",
      });
    }
  });

const payoutClaimSchema = z
  .object({
    payoutRef: z.string().trim().min(4, "Payout reference is required (min 4 characters)").max(120),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

const closeClaimSchema = z
  .object({
    note: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

const createDocumentRequestSchema = z
  .object({
    title: z.string().trim().min(3, "Document title is required").max(160),
    description: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();

const fulfillDocumentRequestSchema = z
  .object({
    documentId: z.coerce.number().int().positive("A valid documentId is required"),
  })
  .strict();

module.exports = {
  listClaimsQuerySchema,
  createClaimSchema,
  reviewClaimSchema,
  payoutClaimSchema,
  closeClaimSchema,
  createDocumentRequestSchema,
  fulfillDocumentRequestSchema,
};
