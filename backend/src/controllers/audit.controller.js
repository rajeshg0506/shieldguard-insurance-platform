const auditService = require("../services/audit.service");

const list = async (req, res) => {
  const data = await auditService.listAuditLogs(req.query);
  res.json({ success: true, data });
};

module.exports = {
  list,
};
