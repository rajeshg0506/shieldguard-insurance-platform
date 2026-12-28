const { z } = require("zod");
const { paginationQuerySchema } = require("./common.validator");

const kycStatusEnum = z.enum(["PENDING", "SUBMITTED", "VERIFIED", "REJECTED"]);
const kycDocTypeEnum = z.enum(["AADHAAR", "PAN", "PASSPORT", "VOTER_ID"]);

const listKycQuerySchema = paginationQuerySchema.extend({
  status: kycStatusEnum.optional(),
});

const submitKycSchema = z
  .object({
    customerId: z.coerce.number().int().positive().optional(),
    documentType: kycDocTypeEnum,
    documentNumber: z
      .string()
      .trim()
      .min(6, "Document number must be at least 6 characters")
      .max(24)
      .regex(/^[A-Za-z0-9\- ]+$/, "Document number contains invalid characters"),
    documentId: z.coerce.number().int().positive().optional().nullable(),
  })
  .strict();

const reviewKycSchema = z
  .object({
    status: z.enum(["VERIFIED", "REJECTED"]),
    rejectionReason: z.string().trim().max(500).optional().nullable(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.status === "REJECTED" && (!data.rejectionReason || data.rejectionReason.trim().length < 5)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rejectionReason"],
        message: "Rejection reason (at least 5 characters) is required",
      });
    }
  });

module.exports = {
  listKycQuerySchema,
  submitKycSchema,
  reviewKycSchema,
};
