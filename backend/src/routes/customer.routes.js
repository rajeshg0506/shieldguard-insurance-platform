const express = require("express");
const customerController = require("../controllers/customer.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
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
  requirePermission("customer:unassigned"),
  validate({ query: listCustomersQuerySchema }),
  customerController.listUnassigned
);
router.get(
  "/agents",
  requirePermission("customer:list_agents"),
  customerController.listAgents
);
router.get(
  "/export",
  requirePermission("customer:export"),
  validate({ query: listCustomersQuerySchema }),
  customerController.exportCsv
);
router.get(
  "/",
  requirePermission("customer:read"),
  validate({ query: listCustomersQuerySchema }),
  customerController.list
);
router.post(
  "/",
  requirePermission("customer:create"),
  validate({ body: createCustomerSchema }),
  customerController.create
);
router.get(
  "/:id",
  requirePermission("customer:read"),
  validate({ params: idParamSchema }),
  customerController.getById
);
router.get(
  "/:id/sensitive",
  requirePermission("customer:read"),
  validate({ params: idParamSchema }),
  customerController.getSensitive
);
router.patch(
  "/:id/assign-agent",
  requirePermission("customer:assign_agent"),
  validate({ params: idParamSchema, body: assignAgentSchema }),
  customerController.assignAgent
);
router.patch(
  "/:id",
  requirePermission("customer:update"),
  validate({ params: idParamSchema, body: updateCustomerSchema }),
  customerController.update
);
router.post(
  "/:id/deactivate",
  requirePermission("customer:deactivate"),
  validate({ params: idParamSchema }),
  customerController.remove
);
router.delete(
  "/:id",
  requirePermission("customer:deactivate"),
  validate({ params: idParamSchema }),
  customerController.remove
);

module.exports = router;
