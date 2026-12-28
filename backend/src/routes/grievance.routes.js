const express = require("express");
const grievanceController = require("../controllers/grievance.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listGrievancesQuerySchema,
  createGrievanceSchema,
  replyGrievanceSchema,
  updateGrievanceStatusSchema,
  escalateGrievanceSchema,
} = require("../validators/grievance.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  requirePermission("grievance:read"),
  validate({ query: listGrievancesQuerySchema }),
  grievanceController.list
);
router.post(
  "/",
  requirePermission("grievance:create"),
  validate({ body: createGrievanceSchema }),
  grievanceController.create
);
router.get(
  "/:id",
  requirePermission("grievance:read"),
  validate({ params: idParamSchema }),
  grievanceController.getById
);
router.post(
  "/:id/messages",
  requirePermission("grievance:reply"),
  validate({ params: idParamSchema, body: replyGrievanceSchema }),
  grievanceController.reply
);
router.patch(
  "/:id/status",
  requirePermission("grievance:manage"),
  validate({ params: idParamSchema, body: updateGrievanceStatusSchema }),
  grievanceController.updateStatus
);
router.post(
  "/:id/escalate",
  requirePermission("grievance:escalate"),
  validate({ params: idParamSchema, body: escalateGrievanceSchema }),
  grievanceController.escalate
);

module.exports = router;
