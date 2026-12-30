const express = require("express");
const adminController = require("../controllers/admin.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { createSensitiveActionLimiter } = require("../middleware/rateLimit.middleware");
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
const adminWriteLimiter = createSensitiveActionLimiter("admin-write", 40);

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
router.post(
  "/users/:id/unlock",
  requirePermission("admin:unlock"),
  validate({ params: idParamSchema }),
  adminController.unlockUser
);
router.post(
  "/users/:id/temp-password/request",
  adminWriteLimiter,
  requirePermission("admin:users"),
  validate({ params: idParamSchema }),
  adminController.requestTempPassword
);
router.post(
  "/users/:id/temp-password/approve",
  adminWriteLimiter,
  requirePermission("admin:users"),
  validate({ params: idParamSchema }),
  adminController.approveTempPassword
);
router.post(
  "/users/:id/temp-password/claim",
  adminWriteLimiter,
  requirePermission("admin:users"),
  validate({ params: idParamSchema }),
  adminController.claimTempPassword
);
router.post(
  "/users/:id/mfa-reset/request",
  adminWriteLimiter,
  requirePermission("admin:users"),
  validate({ params: idParamSchema }),
  adminController.requestMfaReset
);
router.post(
  "/users/:id/mfa-reset/approve",
  adminWriteLimiter,
  requirePermission("admin:users"),
  validate({ params: idParamSchema }),
  adminController.approveMfaReset
);

router.get(
  "/invitations",
  requirePermission("admin:invitations"),
  adminController.listInvitations
);
router.post(
  "/invitations",
  adminWriteLimiter,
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
  adminWriteLimiter,
  requirePermission("admin:config"),
  validate({ params: configKeyParamSchema, body: updateConfigSchema }),
  adminController.updateConfig
);

module.exports = router;
