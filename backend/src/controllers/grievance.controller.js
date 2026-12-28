const grievanceService = require("../services/grievance.service");

const list = async (req, res) => {
  const data = await grievanceService.listGrievances(req.user, req.validated.query);
  res.json({ success: true, data });
};

const getById = async (req, res) => {
  const data = await grievanceService.getGrievanceById(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await grievanceService.createGrievance(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Grievance ticket registered with SLA tracking",
    data,
  });
};

const reply = async (req, res) => {
  const data = await grievanceService.addGrievanceMessage(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.status(201).json({
    success: true,
    message: "Reply added",
    data,
  });
};

const updateStatus = async (req, res) => {
  const data = await grievanceService.updateGrievanceStatus(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: `Grievance status updated to ${req.body.status}`,
    data,
  });
};

const escalate = async (req, res) => {
  const data = await grievanceService.escalateGrievance(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Grievance escalated for senior review",
    data,
  });
};

module.exports = {
  list,
  getById,
  create,
  reply,
  updateStatus,
  escalate,
};
