const commissionService = require("../services/commission.service");

const list = async (req, res) => {
  const data = await commissionService.listCommissions(req.user, req.query);
  res.json({ success: true, data });
};

module.exports = { list };
