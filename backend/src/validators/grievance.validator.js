const { z } = require("zod");
const { paginationQuerySchema } = require("./common.validator");

const grievanceCategoryEnum = z.enum([
  "CLAIM_DELAY",
  "CLAIM_REJECTION",
  "POLICY_SERVICE",
  "PAYMENT_ISSUE",
  "KYC_ISSUE",
  "PRIVACY",
  "OTHER",
]);

const grievancePriorityEnum = z.enum(["LOW", "NORMAL", "HIGH", "CRITICAL"]);

const grievanceStatusEnum = z.enum(["OPEN", "IN_PROGRESS", "ESCALATED", "RESOLVED", "CLOSED"]);

const listGrievancesQuerySchema = paginationQuerySchema.extend({
  status: grievanceStatusEnum.optional(),
  category: grievanceCategoryEnum.optional(),
  priority: grievancePriorityEnum.optional(),
});

const createGrievanceSchema = z
  .object({
    customerId: z.coerce.number().int().positive().optional(),
    policyId: z.coerce.number().int().positive().optional().nullable(),
    claimId: z.coerce.number().int().positive().optional().nullable(),
    category: grievanceCategoryEnum,
    priority: grievancePriorityEnum.default("NORMAL"),
    subject: z.string().trim().min(5, "Subject must be at least 5 characters").max(160),
    description: z.string().trim().min(10, "Description must be at least 10 characters").max(2000),
  })
  .strict();

const replyGrievanceSchema = z
  .object({
    message: z.string().trim().min(2, "Message cannot be empty").max(2000),
    isInternal: z.boolean().optional().default(false),
  })
  .strict();

const updateGrievanceStatusSchema = z
  .object({
    status: z.enum(["IN_PROGRESS", "RESOLVED", "CLOSED"]),
    resolutionSummary: z.string().trim().max(2000).optional().nullable(),
    assignedToId: z.coerce.number().int().positive().optional().nullable(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.status === "RESOLVED" && (!data.resolutionSummary || data.resolutionSummary.trim().length < 10)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["resolutionSummary"],
        message: "Written resolution summary (at least 10 characters) is required to resolve a grievance",
      });
    }
  });

const escalateGrievanceSchema = z
  .object({
    reason: z.string().trim().min(5, "Escalation reason (at least 5 characters) is required").max(1000),
  })
  .strict();

module.exports = {
  listGrievancesQuerySchema,
  createGrievanceSchema,
  replyGrievanceSchema,
  updateGrievanceStatusSchema,
  escalateGrievanceSchema,
};
