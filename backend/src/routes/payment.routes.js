const express = require("express");
const paymentController = require("../controllers/payment.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { createSensitiveActionLimiter } = require("../middleware/rateLimit.middleware");
const { idempotency } = require("../middleware/idempotency.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listPaymentsQuerySchema,
  createPaymentSchema,
  createRazorpayOrderSchema,
  verifyRazorpayPaymentSchema,
  recordOfflinePaymentSchema,
  verifyOfflinePaymentSchema,
  refundPaymentSchema,
} = require("../validators/payment.validator");

const router = express.Router();
const paymentWriteLimiter = createSensitiveActionLimiter("pay-write", 40);

router.use(authenticate);

router.get("/gateway-status", requirePermission("payment:read"), paymentController.gatewayStatus);
router.get("/attempts", requirePermission("payment:read"), paymentController.listAttempts);
router.post(
  "/razorpay/order",
  paymentWriteLimiter,
  requirePermission("payment:create"),
  idempotency("payment:razorpay-order"),
  validate({ body: createRazorpayOrderSchema }),
  paymentController.createRazorpayOrder
);
router.post(
  "/razorpay/verify",
  paymentWriteLimiter,
  requirePermission("payment:create"),
  validate({ body: verifyRazorpayPaymentSchema }),
  paymentController.verifyRazorpay
);
router.get(
  "/export",
  requirePermission("payment:export"),
  validate({ query: listPaymentsQuerySchema }),
  paymentController.exportCsv
);
router.get(
  "/",
  requirePermission("payment:read"),
  validate({ query: listPaymentsQuerySchema }),
  paymentController.list
);
router.post(
  "/",
  paymentWriteLimiter,
  requirePermission("payment:create"),
  idempotency("payment:create"),
  validate({ body: createPaymentSchema }),
  paymentController.create
);
router.post(
  "/offline",
  paymentWriteLimiter,
  requirePermission("payment:record_offline"),
  idempotency("payment:offline"),
  validate({ body: recordOfflinePaymentSchema }),
  paymentController.recordOffline
);
router.get(
  "/:id",
  requirePermission("payment:read"),
  validate({ params: idParamSchema }),
  paymentController.getById
);
router.get(
  "/:id/receipt",
  requirePermission("payment:read"),
  validate({ params: idParamSchema }),
  paymentController.downloadReceipt
);
router.post(
  "/:id/verify-offline",
  paymentWriteLimiter,
  requirePermission("payment:verify_offline"),
  validate({ params: idParamSchema, body: verifyOfflinePaymentSchema }),
  paymentController.verifyOffline
);
router.post(
  "/:id/refund",
  paymentWriteLimiter,
  requirePermission("payment:refund"),
  validate({ params: idParamSchema, body: refundPaymentSchema }),
  paymentController.refund
);
router.post(
  "/:id/reconcile",
  requirePermission("payment:reconcile"),
  validate({ params: idParamSchema }),
  paymentController.reconcile
);

module.exports = router;
