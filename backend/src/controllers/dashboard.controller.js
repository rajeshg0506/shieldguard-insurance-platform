const dashboardService = require("../services/dashboard.service");

const getStats = async (req, res) => {
  const data = await dashboardService.getDashboardStats(req.user);
  res.json({ success: true, data });
};

const getCustomer = async (req, res) => {
  const data = await dashboardService.getCustomerDashboard(req.user);
  res.json({ success: true, data });
};

const getAgent = async (req, res) => {
  const data = await dashboardService.getAgentDashboard(req.user);
  res.json({ success: true, data });
};

const getUnderwriter = async (req, res) => {
  const data = await dashboardService.getUnderwriterDashboard(req.user);
  res.json({ success: true, data });
};

const getClaimsOfficer = async (req, res) => {
  const data = await dashboardService.getClaimsOfficerDashboard(req.user);
  res.json({ success: true, data });
};

const getFinance = async (req, res) => {
  const data = await dashboardService.getFinanceDashboard(req.user);
  res.json({ success: true, data });
};

const getAdmin = async (req, res) => {
  const data = await dashboardService.getAdminDashboard(req.user);
  res.json({ success: true, data });
};

module.exports = {
  getStats,
  getCustomer,
  getAgent,
  getUnderwriter,
  getClaimsOfficer,
  getFinance,
  getAdmin,
};
