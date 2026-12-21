const express = require("express");
const paymentController = require("../controllers/payment.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { authorize } = require("../middleware/role.middleware");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listPaymentsQuerySchema,
  createPaymentSchema,
  markPaidSchema,
} = require("../validators/payment.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/export",
  validate({ query: listPaymentsQuerySchema }),
  paymentController.exportCsv
);
router.get(
  "/",
  validate({ query: listPaymentsQuerySchema }),
  paymentController.list
);
router.post(
  "/",
  validate({ body: createPaymentSchema }),
  paymentController.create
);
router.get(
  "/:id",
  validate({ params: idParamSchema }),
  paymentController.getById
);
router.get(
  "/:id/receipt",
  validate({ params: idParamSchema }),
  paymentController.downloadReceipt
);
router.patch(
  "/:id/pay",
  authorize("ADMIN", "AGENT", "CUSTOMER"),
  validate({ params: idParamSchema, body: markPaidSchema }),
  paymentController.markPaid
);

module.exports = router;
