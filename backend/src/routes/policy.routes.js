const express = require("express");
const policyController = require("../controllers/policy.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { authorize } = require("../middleware/role.middleware");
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
  validate({ query: expiringQuerySchema }),
  policyController.expiring
);
router.get(
  "/export",
  validate({ query: listPoliciesQuerySchema }),
  policyController.exportCsv
);
router.get(
  "/",
  validate({ query: listPoliciesQuerySchema }),
  policyController.list
);
router.post(
  "/",
  authorize("ADMIN", "AGENT"),
  validate({ body: createPolicySchema }),
  policyController.create
);
router.get(
  "/:id",
  validate({ params: idParamSchema }),
  policyController.getById
);
router.get(
  "/:id/certificate",
  validate({ params: idParamSchema }),
  policyController.downloadCertificate
);
router.patch(
  "/:id",
  authorize("ADMIN", "AGENT"),
  validate({ params: idParamSchema, body: updatePolicySchema }),
  policyController.update
);
router.post(
  "/:id/renew",
  authorize("ADMIN", "AGENT"),
  validate({ params: idParamSchema, body: renewPolicySchema }),
  policyController.renew
);
router.post(
  "/:id/cancel",
  authorize("ADMIN", "AGENT"),
  validate({ params: idParamSchema, body: cancelPolicySchema }),
  policyController.cancel
);

module.exports = router;
