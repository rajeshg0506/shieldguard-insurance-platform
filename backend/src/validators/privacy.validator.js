const { z } = require("zod");
const { paginationQuerySchema } = require("./common.validator");

const consentPurposeEnum = z.enum([
  "SERVICE_ESSENTIAL",
  "MARKETING_EMAIL",
  "ANALYTICS",
  "SMS_ALERTS",
]);

const updateConsentSchema = z
  .object({
    purpose: consentPurposeEnum,
    granted: z.boolean(),
  })
  .strict();

const createErasureRequestSchema = z
  .object({
    reason: z.string().trim().min(5, "Please explain your erasure request (min 5 chars)").max(1000),
  })
  .strict();

const listPrivacyRequestsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(["PENDING", "IN_REVIEW", "COMPLETED", "PARTIALLY_COMPLETED", "REJECTED"]).optional(),
  requestType: z.enum(["EXPORT", "ERASURE"]).optional(),
});

const reviewPrivacyRequestSchema = z
  .object({
    status: z.enum(["IN_REVIEW", "PARTIALLY_COMPLETED", "REJECTED"]),
    reviewNotes: z.string().trim().min(5, "Review notes (at least 5 characters) are required").max(1000),
  })
  .strict();

module.exports = {
  updateConsentSchema,
  createErasureRequestSchema,
  listPrivacyRequestsQuerySchema,
  reviewPrivacyRequestSchema,
};
