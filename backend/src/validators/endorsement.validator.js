const { z } = require("zod");
const { paginationQuerySchema, positiveMoneySchema } = require("./common.validator");
const { nomineeInputSchema } = require("./nominee.validator");

const endorsementTypeEnum = z.enum([
  "ADDRESS_CHANGE",
  "PHONE_CHANGE",
  "EMERGENCY_CONTACT_CHANGE",
  "NOMINEE_CHANGE",
  "COVERAGE_CHANGE",
  "ADD_ON_CHANGE",
  "CORRECTION",
]);

const endorsementStatusEnum = z.enum(["PENDING", "APPROVED", "REJECTED"]);

const listEndorsementsQuerySchema = paginationQuerySchema.extend({
  status: endorsementStatusEnum.optional(),
  policyId: z.coerce.number().int().positive().optional(),
});

const createEndorsementSchema = z
  .object({
    policyId: z.coerce.number().int().positive(),
    endorsementType: endorsementTypeEnum,
    reason: z.string().trim().min(5, "Reason must be at least 5 characters").max(1000),
    requestedChanges: z
      .object({
        address: z.string().trim().min(5).max(300).optional(),
        phone: z.string().trim().min(6).max(30).optional(),
        emergencyContact: z.string().trim().min(3).max(160).optional(),
        notes: z.string().trim().max(500).optional(),
        coverageAmount: positiveMoneySchema.optional(),
        addOnCodes: z.array(z.string().trim().min(2).max(50)).max(10).optional(),
        nominees: z.array(nomineeInputSchema).min(1).max(5).optional(),
      })
      .strict(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const c = data.requestedChanges;
    if (data.endorsementType === "ADDRESS_CHANGE" && !c.address) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["requestedChanges", "address"], message: "New address is required" });
    }
    if (data.endorsementType === "PHONE_CHANGE" && !c.phone) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["requestedChanges", "phone"], message: "New phone number is required" });
    }
    if (data.endorsementType === "EMERGENCY_CONTACT_CHANGE" && !c.emergencyContact) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["requestedChanges", "emergencyContact"], message: "Emergency contact is required" });
    }
    if (data.endorsementType === "COVERAGE_CHANGE" && c.coverageAmount === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["requestedChanges", "coverageAmount"], message: "Requested coverage amount is required" });
    }
    if (data.endorsementType === "ADD_ON_CHANGE" && !Array.isArray(c.addOnCodes)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["requestedChanges", "addOnCodes"], message: "addOnCodes array is required" });
    }
    if (data.endorsementType === "NOMINEE_CHANGE") {
      if (!Array.isArray(c.nominees) || c.nominees.length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["requestedChanges", "nominees"], message: "At least one nominee is required" });
      } else {
        const sum = c.nominees.reduce((acc, n) => acc + Number(n.sharePercent || 0), 0);
        if (sum !== 100) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["requestedChanges", "nominees"], message: `Nominee shares must total 100% (got ${sum}%)` });
        }
      }
    }
  });

const reviewEndorsementSchema = z
  .object({
    status: z.enum(["APPROVED", "REJECTED"]),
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

module.exports = {
  listEndorsementsQuerySchema,
  createEndorsementSchema,
  reviewEndorsementSchema,
};
