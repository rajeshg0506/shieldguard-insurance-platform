const express = require("express");
const cancellationController = require("../controllers/cancellation.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listCancellationsQuerySchema,
  reviewCancellationSchema,
  payoutCancellationSchema,
} = require("../validators/cancellation.validator");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("cancellation:read"), validate({ query: listCancellationsQuerySchema }), cancellationController.list);
router.patch(
  "/:id/review",
  requirePermission("cancellation:review"),
  validate({ params: idParamSchema, body: reviewCancellationSchema }),
  cancellationController.review
);
router.post(
  "/:id/payout",
  requirePermission("cancellation:payout"),
  validate({ params: idParamSchema, body: payoutCancellationSchema }),
  cancellationController.payout
);

module.exports = router;
