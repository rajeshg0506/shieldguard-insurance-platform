const express = require("express");
const reconciliationController = require("../controllers/reconciliation.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");

const router = express.Router();

router.use(authenticate);

router.get("/runs", requirePermission("reconciliation:read"), reconciliationController.listRuns);
router.post("/run", requirePermission("reconciliation:run"), reconciliationController.runNow);
router.patch(
  "/mismatches/:id/resolve",
  requirePermission("reconciliation:run"),
  validate({ params: idParamSchema }),
  reconciliationController.resolve
);
router.post(
  "/mismatches/:id/propose-resolution",
  requirePermission("payment:record_offline"),
  validate({ params: idParamSchema }),
  reconciliationController.proposeResolution
);
router.post(
  "/mismatches/:id/approve-resolution",
  requirePermission("payment:verify_offline"),
  validate({ params: idParamSchema }),
  reconciliationController.approveResolution
);

module.exports = router;
