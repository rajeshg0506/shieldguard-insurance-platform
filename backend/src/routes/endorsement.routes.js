const express = require("express");
const endorsementController = require("../controllers/endorsement.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listEndorsementsQuerySchema,
  createEndorsementSchema,
  reviewEndorsementSchema,
} = require("../validators/endorsement.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  requirePermission("endorsement:read"),
  validate({ query: listEndorsementsQuerySchema }),
  endorsementController.list
);
router.post(
  "/",
  requirePermission("endorsement:create"),
  validate({ body: createEndorsementSchema }),
  endorsementController.create
);
router.patch(
  "/:id/review",
  requirePermission("endorsement:review"),
  validate({ params: idParamSchema, body: reviewEndorsementSchema }),
  endorsementController.review
);

module.exports = router;
