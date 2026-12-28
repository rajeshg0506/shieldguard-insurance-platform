const express = require("express");
const paymentController = require("../controllers/payment.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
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

router.use(authenticate);

router.get("/gateway-status", requirePermission("payment:read"), paymentController.gatewayStatus);
router.get("/attempts", requirePermission("payment:read"), paymentController.listAttempts);
router.post(
  "/razorpay/order",
  requirePermission("payment:create"),
  validate({ body: createRazorpayOrderSchema }),
  paymentController.createRazorpayOrder
);
router.post(
  "/razorpay/verify",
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
  requirePermission("payment:create"),
  validate({ body: createPaymentSchema }),
  paymentController.create
);
router.post(
  "/offline",
  requirePermission("payment:record_offline"),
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
  requirePermission("payment:verify_offline"),
  validate({ params: idParamSchema, body: verifyOfflinePaymentSchema }),
  paymentController.verifyOffline
);
router.post(
  "/:id/refund",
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
