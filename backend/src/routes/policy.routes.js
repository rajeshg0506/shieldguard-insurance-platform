const express = require("express");
const policyController = require("../controllers/policy.controller");
const cancellationController = require("../controllers/cancellation.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listPoliciesQuerySchema,
  createPolicySchema,
  updatePolicySchema,
  renewPolicySchema,
  revivePolicySchema,
  cancelPolicySchema,
  createPolicyChangeRequestSchema,
  reviewPolicyChangeRequestSchema,
  listPolicyChangeRequestsQuerySchema,
  expiringQuerySchema,
} = require("../validators/policy.validator");
const { putNomineesSchema } = require("../validators/nominee.validator");
const { requestFreelookSchema, requestUnderwriterCancelSchema } = require("../validators/cancellation.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/expiring",
  requirePermission("policy:read"),
  validate({ query: expiringQuerySchema }),
  policyController.expiring
);
router.get(
  "/export",
  requirePermission("policy:export"),
  validate({ query: listPoliciesQuerySchema }),
  policyController.exportCsv
);
router.get(
  "/",
  requirePermission("policy:read"),
  validate({ query: listPoliciesQuerySchema }),
  policyController.list
);
router.post(
  "/",
  requirePermission("policy:create"),
  validate({ body: createPolicySchema }),
  policyController.create
);
router.get(
  "/change-requests",
  requirePermission("policy:read"),
  validate({ query: listPolicyChangeRequestsQuerySchema }),
  policyController.listChangeRequests
);
router.post(
  "/change-requests/:id/review",
  requirePermission("policy:update"),
  validate({ params: idParamSchema, body: reviewPolicyChangeRequestSchema }),
  policyController.reviewChangeRequest
);
router.post(
  "/:id/change-requests",
  requirePermission("policy:update"),
  validate({ params: idParamSchema, body: createPolicyChangeRequestSchema }),
  policyController.createChangeRequest
);
router.get(
  "/:id",
  requirePermission("policy:read"),
  validate({ params: idParamSchema }),
  policyController.getById
);
router.get(
  "/:id/certificate",
  requirePermission("policy:read"),
  validate({ params: idParamSchema }),
  policyController.downloadCertificate
);
router.get(
  "/:id/cis",
  requirePermission("policy:read"),
  validate({ params: idParamSchema }),
  policyController.getCis
);
router.get(
  "/:id/cis/pdf",
  requirePermission("policy:read"),
  validate({ params: idParamSchema }),
  policyController.downloadCisPdf
);
router.post(
  "/:id/freelook-cancel",
  requirePermission("cancellation:create"),
  validate({ params: idParamSchema, body: requestFreelookSchema }),
  cancellationController.requestFreelook
);
router.post(
  "/:id/underwriter-cancel",
  requirePermission("policy:cancel"),
  validate({ params: idParamSchema, body: requestUnderwriterCancelSchema }),
  cancellationController.requestUnderwriterCancel
);
router.get(
  "/:id/schedule",
  requirePermission("policy:read"),
  validate({ params: idParamSchema }),
  policyController.getSchedule
);
router.get(
  "/:id/nominees",
  requirePermission("policy:read"),
  validate({ params: idParamSchema }),
  policyController.getNominees
);
router.put(
  "/:id/nominees",
  requirePermission("policy:nominees"),
  validate({ params: idParamSchema, body: putNomineesSchema }),
  policyController.putNominees
);
router.post(
  "/:id/revive",
  requirePermission("policy:revive"),
  validate({ params: idParamSchema, body: revivePolicySchema }),
  policyController.revive
);
router.patch(
  "/:id",
  requirePermission("policy:update"),
  validate({ params: idParamSchema, body: updatePolicySchema }),
  policyController.update
);
router.get(
  "/:id/renewal-preview",
  requirePermission("policy:read"),
  validate({ params: idParamSchema }),
  policyController.renewalPreview
);
router.post(
  "/:id/renew",
  requirePermission("policy:renew"),
  validate({ params: idParamSchema, body: renewPolicySchema }),
  policyController.renew
);
router.post(
  "/:id/cancel",
  requirePermission("policy:cancel"),
  validate({ params: idParamSchema, body: cancelPolicySchema }),
  policyController.cancel
);

module.exports = router;
