const express = require("express");
const planController = require("../controllers/plan.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { authorize } = require("../middleware/role.middleware");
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

router.get("/", validate({ query: listPlansQuerySchema }), planController.list);
router.post("/quote", validate({ body: quoteRequestSchema }), planController.quote);
router.post(
  "/",
  authorize("ADMIN"),
  validate({ body: createPlanSchema }),
  planController.create
);
router.patch(
  "/:id",
  authorize("ADMIN"),
  validate({ params: idParamSchema, body: updatePlanSchema }),
  planController.update
);

module.exports = router;
