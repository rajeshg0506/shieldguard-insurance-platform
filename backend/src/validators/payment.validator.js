const { z } = require("zod");
const { paginationQuerySchema } = require("./common.validator");

const paymentStatusEnum = z.enum(["PAID", "PENDING", "OVERDUE"]);
const paymentMethodEnum = z.enum(["CARD", "BANK_TRANSFER", "UPI", "CASH", "CHECK"]);

const billingPeriodSchema = z
  .string()
  .trim()
  .regex(
    /^\d{4}(?:-(?:0[1-9]|1[0-2])|-Q[1-4])?$/,
    "billingPeriod must be YYYY, YYYY-MM, or YYYY-Q1..Q4"
  );

const listPaymentsQuerySchema = paginationQuerySchema.extend({
  paymentStatus: paymentStatusEnum.optional(),
  policyId: z.coerce.number().int().positive().optional(),
  customerId: z.coerce.number().int().positive().optional(),
  paymentMethod: paymentMethodEnum.optional(),
});

// Strict schema: clients cannot send amount or paymentStatus. Both are determined on the server.
const createPaymentSchema = z
  .object({
    policyId: z.coerce.number().int().positive(),
    billingPeriod: billingPeriodSchema.optional(),
    paymentMethod: paymentMethodEnum.default("BANK_TRANSFER"),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

module.exports = {
  listPaymentsQuerySchema,
  createPaymentSchema,
  billingPeriodSchema,
};
