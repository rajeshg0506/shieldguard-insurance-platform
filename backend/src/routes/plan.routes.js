const express = require("express");
const planController = require("../controllers/plan.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listPlansQuerySchema,
  createPlanSchema,
  updatePlanSchema,
  quoteRequestSchema,
} = require("../validators/plan.validator");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("plan:read"), validate({ query: listPlansQuerySchema }), planController.list);
router.post("/quote", requirePermission("plan:quote"), validate({ body: quoteRequestSchema }), planController.quote);
router.post(
  "/",
  requirePermission("plan:manage"),
  validate({ body: createPlanSchema }),
  planController.create
);
router.patch(
  "/:id",
  requirePermission("plan:manage"),
  validate({ params: idParamSchema, body: updatePlanSchema }),
  planController.update
);

module.exports = router;
