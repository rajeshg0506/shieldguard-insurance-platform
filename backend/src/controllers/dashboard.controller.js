const dashboardService = require("../services/dashboard.service");

const getStats = async (req, res) => {
  const data = await dashboardService.getDashboardStats(req.user);
  res.json({ success: true, data });
};

module.exports = {
  getStats,
};
