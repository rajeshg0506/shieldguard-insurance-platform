const express = require("express");
const claimController = require("../controllers/claim.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { createSensitiveActionLimiter } = require("../middleware/rateLimit.middleware");
const { idempotency } = require("../middleware/idempotency.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listClaimsQuerySchema,
  createClaimSchema,
  reviewClaimSchema,
  payoutClaimSchema,
  closeClaimSchema,
  createDocumentRequestSchema,
  fulfillDocumentRequestSchema,
} = require("../validators/claim.validator");

const router = express.Router();
const claimWriteLimiter = createSensitiveActionLimiter("claim-write", 40);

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
  claimWriteLimiter,
  requirePermission("claim:create"),
  idempotency("claim:create"),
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
router.get(
  "/:id/history",
  requirePermission("claim:read"),
  validate({ params: idParamSchema }),
  claimController.history
);
router.post(
  "/:id/document-requests",
  requirePermission("claim:review"),
  validate({ params: idParamSchema, body: createDocumentRequestSchema }),
  claimController.requestDocument
);
router.patch(
  "/:id/document-requests/:reqId",
  requirePermission("claim:create"),
  validate({ body: fulfillDocumentRequestSchema }),
  claimController.fulfillDocument
);
router.patch(
  "/:id/review",
  claimWriteLimiter,
  requirePermission("claim:review"),
  validate({ params: idParamSchema, body: reviewClaimSchema }),
  claimController.review
);
router.post(
  "/:id/payout",
  claimWriteLimiter,
  requirePermission("claim:payout"),
  validate({ params: idParamSchema, body: payoutClaimSchema }),
  claimController.payout
);
router.post(
  "/:id/close",
  requirePermission("claim:close"),
  validate({ params: idParamSchema, body: closeClaimSchema }),
  claimController.close
);

module.exports = router;
