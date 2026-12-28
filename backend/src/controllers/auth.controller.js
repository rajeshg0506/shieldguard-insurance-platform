const authService = require("../services/auth.service");
const adminService = require("../services/admin.service");

const register = async (req, res) => {
  const data = await authService.register(req.body, { ipAddress: req.ip });
  res.status(202).json({
    success: true,
    message: data.message,
    data: { accepted: data.accepted },
  });
};

const login = async (req, res) => {
  const data = await authService.login(req.body, { ipAddress: req.ip });
  res.json({
    success: true,
    message: "Login successful",
    data,
  });
};

const getMe = async (req, res) => {
  const user = await authService.getMe(req.user.id);
  res.json({
    success: true,
    data: user,
  });
};

const updateProfile = async (req, res) => {
  const user = await authService.updateProfile(req.user.id, req.body, {
    ipAddress: req.ip,
  });
  res.json({
    success: true,
    message: "Profile updated successfully",
    data: user,
  });
};

const changePassword = async (req, res) => {
  const result = await authService.changePassword(req.user.id, req.body, {
    ipAddress: req.ip,
  });
  res.json({
    success: true,
    message: result.message,
  });
};

const logout = async (req, res) => {
  const result = await authService.logout(req.user.id, { ipAddress: req.ip });
  res.json({
    success: true,
    message: result.message,
  });
};

const acceptInvitation = async (req, res) => {
  const user = await adminService.acceptInvitation(req.body, { ipAddress: req.ip });
  res.status(201).json({
    success: true,
    message: "Invitation accepted. You can now sign in.",
    data: { user },
  });
};

module.exports = {
  register,
  login,
  acceptInvitation,
  getMe,
  updateProfile,
  changePassword,
  logout,
};
