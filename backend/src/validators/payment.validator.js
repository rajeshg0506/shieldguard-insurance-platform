const { z } = require("zod");
const {
  dateInputSchema,
  paginationQuerySchema,
  positiveMoneySchema,
} = require("./common.validator");

const paymentStatusEnum = z.enum(["PAID", "PENDING", "OVERDUE"]);
const paymentMethodEnum = z.enum(["CARD", "BANK_TRANSFER", "UPI", "CASH", "CHECK"]);

const listPaymentsQuerySchema = paginationQuerySchema.extend({
  paymentStatus: paymentStatusEnum.optional(),
  policyId: z.coerce.number().int().positive().optional(),
  customerId: z.coerce.number().int().positive().optional(),
  paymentMethod: paymentMethodEnum.optional(),
});

const createPaymentSchema = z.object({
  policyId: z.coerce.number().int().positive(),
  amount: positiveMoneySchema,
  paymentDate: dateInputSchema.optional(),
  dueDate: dateInputSchema.optional().nullable(),
  paymentStatus: paymentStatusEnum.default("PAID"),
  paymentMethod: paymentMethodEnum.default("BANK_TRANSFER"),
  transactionRef: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

const markPaidSchema = z.object({
  paymentMethod: paymentMethodEnum.optional(),
  transactionRef: z.string().trim().max(120).optional().nullable(),
  paymentDate: dateInputSchema.optional(),
  notes: z.string().trim().max(500).optional().nullable(),
});

module.exports = {
  listPaymentsQuerySchema,
  createPaymentSchema,
  markPaidSchema,
};
