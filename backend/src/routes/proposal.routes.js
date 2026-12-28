const express = require("express");
const proposalController = require("../controllers/proposal.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listProposalsQuerySchema,
  createProposalSchema,
  reviewProposalSchema,
} = require("../validators/proposal.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  requirePermission("proposal:read"),
  validate({ query: listProposalsQuerySchema }),
  proposalController.list
);
router.post(
  "/",
  requirePermission("proposal:create"),
  validate({ body: createProposalSchema }),
  proposalController.create
);
router.get(
  "/:id",
  requirePermission("proposal:read"),
  validate({ params: idParamSchema }),
  proposalController.getById
);
router.patch(
  "/:id/review",
  requirePermission("proposal:review"),
  validate({ params: idParamSchema, body: reviewProposalSchema }),
  proposalController.review
);
router.post(
  "/:id/issue-policy",
  requirePermission("policy:create"),
  validate({ params: idParamSchema }),
  proposalController.issuePolicy
);

module.exports = router;
