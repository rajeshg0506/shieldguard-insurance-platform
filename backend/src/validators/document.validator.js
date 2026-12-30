const { z } = require("zod");
const { paginationQuerySchema } = require("./common.validator");

const documentCategoryEnum = z.enum(["KYC", "POLICY", "CLAIM", "PAYMENT", "OTHER"]);

const listDocumentsQuerySchema = paginationQuerySchema.extend({
  customerId: z.coerce.number().int().positive().optional(),
  policyId: z.coerce.number().int().positive().optional(),
  claimId: z.coerce.number().int().positive().optional(),
  category: documentCategoryEnum.optional(),
});

const uploadDocumentBodySchema = z.object({
  customerId: z.coerce.number().int().positive().optional(),
  policyId: z.coerce.number().int().positive().optional(),
  claimId: z.coerce.number().int().positive().optional(),
  category: documentCategoryEnum.default("OTHER"),
});

const legalHoldBodySchema = z
  .object({
    legalHold: z.boolean(),
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .strict();

module.exports = {
  listDocumentsQuerySchema,
  uploadDocumentBodySchema,
  legalHoldBodySchema,
};
