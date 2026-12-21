const { z } = require("zod");

const idParamSchema = z.object({
  id: z.coerce.number().int().positive("ID must be a positive integer"),
});

const paginationQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  search: z.string().trim().max(120).optional(),
});

const dateInputSchema = z
  .union([z.string().min(1), z.date()])
  .transform((val, ctx) => {
    const d = val instanceof Date ? val : new Date(val);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Must be a valid date",
      });
      return z.NEVER;
    }
    return d;
  });

const positiveMoneySchema = z.coerce
  .number()
  .finite("Amount must be a finite number")
  .positive("Amount must be greater than zero")
  .max(100_000_000, "Amount exceeds allowed limit");

const nonNegativeMoneySchema = z.coerce
  .number()
  .finite("Amount must be a finite number")
  .min(0, "Amount cannot be negative")
  .max(100_000_000, "Amount exceeds allowed limit");

module.exports = {
  idParamSchema,
  paginationQuerySchema,
  dateInputSchema,
  positiveMoneySchema,
  nonNegativeMoneySchema,
};
