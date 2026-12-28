const authService = require("../services/auth.service");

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

module.exports = {
  register,
  login,
  getMe,
  updateProfile,
  changePassword,
  logout,
};
