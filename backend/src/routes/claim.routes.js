const express = require("express");
const claimController = require("../controllers/claim.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listClaimsQuerySchema,
  createClaimSchema,
  reviewClaimSchema,
  payoutClaimSchema,
} = require("../validators/claim.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/export",
  requirePermission("claim:export"),
  validate({ query: listClaimsQuerySchema }),
  claimController.exportCsv
);
router.get(
  "/",
  requirePermission("claim:read"),
  validate({ query: listClaimsQuerySchema }),
  claimController.list
);
router.post(
  "/",
  requirePermission("claim:create"),
  validate({ body: createClaimSchema }),
  claimController.create
);
router.get(
  "/:id",
  requirePermission("claim:read"),
  validate({ params: idParamSchema }),
  claimController.getById
);
router.get(
  "/:id/summary",
  requirePermission("claim:read"),
  validate({ params: idParamSchema }),
  claimController.downloadSummary
);
router.patch(
  "/:id/review",
  requirePermission("claim:review"),
  validate({ params: idParamSchema, body: reviewClaimSchema }),
  claimController.review
);
router.post(
  "/:id/payout",
  requirePermission("claim:payout"),
  validate({ params: idParamSchema, body: payoutClaimSchema }),
  claimController.payout
);

module.exports = router;
