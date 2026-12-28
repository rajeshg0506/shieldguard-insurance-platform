const express = require("express");
const adminController = require("../controllers/admin.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listUsersQuerySchema,
  updateUserStatusSchema,
  updateUserRoleSchema,
  createInvitationSchema,
  updateConfigSchema,
  configKeyParamSchema,
} = require("../validators/admin.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/users",
  requirePermission("admin:users"),
  validate({ query: listUsersQuerySchema }),
  adminController.listUsers
);
router.patch(
  "/users/:id/status",
  requirePermission("admin:users"),
  validate({ params: idParamSchema, body: updateUserStatusSchema }),
  adminController.setUserStatus
);
router.patch(
  "/users/:id/role",
  requirePermission("admin:users"),
  validate({ params: idParamSchema, body: updateUserRoleSchema }),
  adminController.setUserRole
);

router.get(
  "/invitations",
  requirePermission("admin:invitations"),
  adminController.listInvitations
);
router.post(
  "/invitations",
  requirePermission("admin:invitations"),
  validate({ body: createInvitationSchema }),
  adminController.createInvitation
);
router.delete(
  "/invitations/:id",
  requirePermission("admin:invitations"),
  validate({ params: idParamSchema }),
  adminController.revokeInvitation
);

router.get(
  "/config",
  requirePermission("admin:config"),
  adminController.listConfigs
);
router.patch(
  "/config/:key",
  requirePermission("admin:config"),
  validate({ params: configKeyParamSchema, body: updateConfigSchema }),
  adminController.updateConfig
);

module.exports = router;
