const adminService = require("../services/admin.service");
const configService = require("../services/config.service");

const listUsers = async (req, res) => {
  const data = await adminService.listUsers(req.validated.query);
  res.json({ success: true, data });
};

const setUserStatus = async (req, res) => {
  const data = await adminService.setUserStatus(
    req.user,
    req.validated.params.id,
    req.body.isActive,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: req.body.isActive ? "User activated" : "User deactivated and sessions revoked",
    data,
  });
};

const setUserRole = async (req, res) => {
  const data = await adminService.setUserRole(
    req.user,
    req.validated.params.id,
    req.body.role,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: `User role updated to ${data.role}. Active sessions revoked.`,
    data,
  });
};

const unlockUser = async (req, res) => {
  const data = await adminService.unlockUser(req.user, req.validated.params.id, {
    ipAddress: req.ip,
  });
  res.json({
    success: true,
    message: "Account lockout cleared",
    data,
  });
};

const listInvitations = async (_req, res) => {
  const data = await adminService.listInvitations();
  res.json({ success: true, data });
};

const createInvitation = async (req, res) => {
  const data = await adminService.createInvitation(req.user, req.body, { ipAddress: req.ip });
  res.status(201).json({
    success: true,
    message: "Staff invitation created. Share the token securely; it is shown only once.",
    data,
  });
};

const revokeInvitation = async (req, res) => {
  const data = await adminService.revokeInvitation(req.user, req.validated.params.id, {
    ipAddress: req.ip,
  });
  res.json({ success: true, message: "Invitation revoked", data });
};

const listConfigs = async (_req, res) => {
  const data = await configService.listConfigs();
  res.json({ success: true, data });
};

const updateConfig = async (req, res) => {
  const data = await configService.updateConfig(
    req.user,
    req.validated.params.key,
    req.body.value,
    { ipAddress: req.ip }
  );
  res.json({ success: true, message: "Configuration updated", data });
};

const requestTempPassword = async (req, res) => {
  const data = await adminService.requestTempPasswordReset(
    req.user,
    req.validated.params.id,
    String(req.body?.reason || "").trim(),
    { ipAddress: req.ip }
  );
  res.status(201).json({
    success: true,
    message: "Temporary password request created. A second ADMIN must approve it.",
    data,
  });
};

const approveTempPassword = async (req, res) => {
  const data = await adminService.approveTempPasswordReset(
    req.user,
    req.validated.params.id,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message:
      data.deliveredVia === "EMAIL"
        ? "Approved. A single-use 30-minute reset link was emailed to the user."
        : "Approved. The requesting administrator may claim the one-time password once.",
    data,
  });
};

const claimTempPassword = async (req, res) => {
  const data = await adminService.claimTempPassword(
    req.user,
    req.validated.params.id,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Temporary password claimed (shown once). User must change it on first login.",
    data,
  });
};

const requestMfaReset = async (req, res) => {
  const data = await adminService.requestMfaReset(
    req.user,
    req.validated.params.id,
    String(req.body?.reason || "").trim(),
    { ipAddress: req.ip }
  );
  res.status(201).json({
    success: true,
    message: "MFA reset request created. A second ADMIN must approve it.",
    data,
  });
};

const approveMfaReset = async (req, res) => {
  const data = await adminService.approveMfaReset(req.user, req.validated.params.id, {
    ipAddress: req.ip,
  });
  res.json({
    success: true,
    message: "MFA reset approved. All sessions revoked and owner notified.",
    data,
  });
};

module.exports = {
  listUsers,
  setUserStatus,
  setUserRole,
  unlockUser,
  requestTempPassword,
  approveTempPassword,
  claimTempPassword,
  requestMfaReset,
  approveMfaReset,
  listInvitations,
  createInvitation,
  revokeInvitation,
  listConfigs,
  updateConfig,
};
