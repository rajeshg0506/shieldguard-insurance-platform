const express = require("express");
const customerController = require("../controllers/customer.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { authorize } = require("../middleware/role.middleware");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listCustomersQuerySchema,
  createCustomerSchema,
  updateCustomerSchema,
  assignAgentSchema,
} = require("../validators/customer.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/unassigned",
  authorize("ADMIN"),
  validate({ query: listCustomersQuerySchema }),
  customerController.listUnassigned
);
router.get(
  "/agents",
  authorize("ADMIN", "AGENT"),
  customerController.listAgents
);
router.get(
  "/export",
  authorize("ADMIN", "AGENT"),
  validate({ query: listCustomersQuerySchema }),
  customerController.exportCsv
);
router.get(
  "/",
  authorize("ADMIN", "AGENT"),
  validate({ query: listCustomersQuerySchema }),
  customerController.list
);
router.post(
  "/",
  authorize("ADMIN", "AGENT"),
  validate({ body: createCustomerSchema }),
  customerController.create
);
router.get(
  "/:id",
  validate({ params: idParamSchema }),
  customerController.getById
);
router.patch(
  "/:id/assign-agent",
  authorize("ADMIN"),
  validate({ params: idParamSchema, body: assignAgentSchema }),
  customerController.assignAgent
);
router.patch(
  "/:id",
  validate({ params: idParamSchema, body: updateCustomerSchema }),
  customerController.update
);
router.post(
  "/:id/deactivate",
  authorize("ADMIN"),
  validate({ params: idParamSchema }),
  customerController.remove
);
router.delete(
  "/:id",
  authorize("ADMIN"),
  validate({ params: idParamSchema }),
  customerController.remove
);

module.exports = router;
