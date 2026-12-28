const express = require("express");
const kycController = require("../controllers/kyc.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const { listKycQuerySchema, submitKycSchema, reviewKycSchema } = require("../validators/kyc.validator");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("kyc:read"), validate({ query: listKycQuerySchema }), kycController.list);
router.get(
  "/customer/:id",
  requirePermission("kyc:read"),
  validate({ params: idParamSchema }),
  kycController.getByCustomer
);
router.post("/", requirePermission("kyc:submit"), validate({ body: submitKycSchema }), kycController.submit);
router.patch(
  "/:id/review",
  requirePermission("kyc:verify"),
  validate({ params: idParamSchema, body: reviewKycSchema }),
  kycController.review
);

module.exports = router;
