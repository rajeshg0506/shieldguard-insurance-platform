const express = require("express");
const policyController = require("../controllers/policy.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listPoliciesQuerySchema,
  createPolicySchema,
  updatePolicySchema,
  renewPolicySchema,
  cancelPolicySchema,
  expiringQuerySchema,
} = require("../validators/policy.validator");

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
router.patch(
  "/:id",
  requirePermission("policy:update"),
  validate({ params: idParamSchema, body: updatePolicySchema }),
  policyController.update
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
