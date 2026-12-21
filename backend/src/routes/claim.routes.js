const express = require("express");
const claimController = require("../controllers/claim.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { authorize } = require("../middleware/role.middleware");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listClaimsQuerySchema,
  createClaimSchema,
  reviewClaimSchema,
} = require("../validators/claim.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/export",
  validate({ query: listClaimsQuerySchema }),
  claimController.exportCsv
);
router.get(
  "/",
  validate({ query: listClaimsQuerySchema }),
  claimController.list
);
router.post(
  "/",
  validate({ body: createClaimSchema }),
  claimController.create
);
router.get(
  "/:id",
  validate({ params: idParamSchema }),
  claimController.getById
);
router.get(
  "/:id/summary",
  validate({ params: idParamSchema }),
  claimController.downloadSummary
);
router.patch(
  "/:id/review",
  authorize("ADMIN", "AGENT"),
  validate({ params: idParamSchema, body: reviewClaimSchema }),
  claimController.review
);

module.exports = router;
