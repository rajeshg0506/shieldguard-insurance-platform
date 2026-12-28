const { z } = require("zod");
const { paginationQuerySchema, positiveMoneySchema } = require("./common.validator");

const paymentStatusEnum = z.enum(["PAID", "PENDING", "OVERDUE", "VOID"]);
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

// Strict schema: clients cannot send amount, paymentStatus, or free-text billingPeriod.
// Every payment request must be bound to an existing PremiumSchedule installment row.
const createPaymentSchema = z
  .object({
    policyId: z.coerce.number().int().positive(),
    scheduleId: z.coerce.number().int().positive("scheduleId is required; legacy free-text billingPeriod payments are disabled"),
    paymentMethod: paymentMethodEnum.default("BANK_TRANSFER"),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

// Razorpay order creation: tied strictly to a PremiumSchedule row; NO client amount/currency.
const createRazorpayOrderSchema = z
  .object({
    scheduleId: z.coerce.number().int().positive(),
  })
  .strict();

// Client-side checkout callback verification (never trusts redirect alone; server verifies HMAC + state).
const verifyRazorpayPaymentSchema = z
  .object({
    razorpayOrderId: z.string().trim().min(6).max(120),
    razorpayPaymentId: z.string().trim().min(6).max(120),
    razorpaySignature: z.string().trim().min(32).max(256),
  })
  .strict();

// FINANCE maker step: record offline payment (cheque / bank transfer) with mandatory reference & proof document.
const recordOfflinePaymentSchema = z
  .object({
    policyId: z.coerce.number().int().positive(),
    scheduleId: z.coerce.number().int().positive().optional().nullable(),
    billingPeriod: billingPeriodSchema.optional(),
    paymentMethod: z.enum(["BANK_TRANSFER", "CHECK"]),
    transactionRef: z.string().trim().min(4, "Reference number is required").max(120),
    proofDocumentId: z.coerce.number().int().positive("Proof document is required"),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

const verifyOfflinePaymentSchema = z
  .object({
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

const refundPaymentSchema = z
  .object({
    amount: positiveMoneySchema,
    refundRef: z.string().trim().min(4, "Refund reference is required").max(120),
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

module.exports = {
  listPaymentsQuerySchema,
  createPaymentSchema,
  createRazorpayOrderSchema,
  verifyRazorpayPaymentSchema,
  recordOfflinePaymentSchema,
  verifyOfflinePaymentSchema,
  refundPaymentSchema,
  billingPeriodSchema,
};
