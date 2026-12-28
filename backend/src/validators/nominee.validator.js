const { z } = require("zod");
const { dateInputSchema } = require("./common.validator");

function isMinorAtDate(dob, refDate = new Date()) {
  const birth = new Date(dob);
  const ageYears =
    refDate.getUTCFullYear() -
    birth.getUTCFullYear() -
    (refDate.getUTCMonth() < birth.getUTCMonth() ||
    (refDate.getUTCMonth() === birth.getUTCMonth() && refDate.getUTCDate() < birth.getUTCDate())
      ? 1
      : 0);
  return ageYears < 18;
}

const nomineeItemSchema = z
  .object({
    name: z.string().trim().min(2, "Nominee name is required").max(120),
    relationship: z.string().trim().min(2, "Relationship is required").max(60),
    dob: dateInputSchema.refine((d) => d <= new Date(), {
      message: "Nominee date of birth cannot be in the future",
    }),
    sharePercent: z.coerce.number().int().min(1, "Share must be at least 1%").max(100),
    guardianName: z.string().trim().max(120).optional().nullable(),
    phone: z.string().trim().max(30).optional().nullable(),
  })
  .strict();

function refineNominees(nominees, ctx, path = ["nominees"]) {
  if (!Array.isArray(nominees) || nominees.length === 0) return;
  let totalShare = 0;
  nominees.forEach((nom, idx) => {
    totalShare += nom.sharePercent;
    if (isMinorAtDate(nom.dob) && (!nom.guardianName || nom.guardianName.trim().length < 2)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...path, idx, "guardianName"],
        message: "Guardian name is required for minor nominees (under 18)",
      });
    }
  });
  if (totalShare !== 100) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path,
      message: `Nominee shares must total exactly 100% (got ${totalShare}%)`,
    });
  }
}

const nomineesArraySchema = z
  .array(nomineeItemSchema)
  .min(1, "At least one nominee is required")
  .max(6)
  .superRefine((nominees, ctx) => refineNominees(nominees, ctx, []));

const putNomineesSchema = z
  .object({
    nominees: nomineesArraySchema,
  })
  .strict();

module.exports = {
  isMinorAtDate,
  nomineeItemSchema,
  refineNominees,
  nomineesArraySchema,
  putNomineesSchema,
};
