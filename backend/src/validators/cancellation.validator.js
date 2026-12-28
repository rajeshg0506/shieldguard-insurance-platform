const { z } = require("zod");
const { paginationQuerySchema } = require("./common.validator");

const cancellationStatusEnum = z.enum([
  "PENDING_REVIEW",
  "APPROVED_PENDING_PAYOUT",
  "REFUND_PAID",
  "REJECTED",
]);

const listCancellationsQuerySchema = paginationQuerySchema.extend({
  status: cancellationStatusEnum.optional(),
});

const requestFreelookSchema = z
  .object({
    reason: z.string().trim().min(5, "Reason must be at least 5 characters").max(1000),
  })
  .strict();

const requestUnderwriterCancelSchema = z
  .object({
    cancellationType: z.enum(["FRAUD", "NON_DISCLOSURE"]),
    reason: z.string().trim().min(10, "Written reason (at least 10 characters) is required").max(1000),
  })
  .strict();

const reviewCancellationSchema = z
  .object({
    status: z.enum(["APPROVED_PENDING_PAYOUT", "REJECTED"]),
    reviewNotes: z.string().trim().max(1000).optional().nullable(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.status === "REJECTED" && (!data.reviewNotes || data.reviewNotes.trim().length < 5)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reviewNotes"],
        message: "Rejection reason (at least 5 characters) is required",
      });
    }
  });

const payoutCancellationSchema = z
  .object({
    payoutRef: z.string().trim().min(4, "Payout reference is required").max(120),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

module.exports = {
  listCancellationsQuerySchema,
  requestFreelookSchema,
  requestUnderwriterCancelSchema,
  reviewCancellationSchema,
  payoutCancellationSchema,
};
