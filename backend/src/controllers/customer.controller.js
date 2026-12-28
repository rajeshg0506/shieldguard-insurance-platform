const customerService = require("../services/customer.service");
const { sendCsv } = require("../utils/csv");

const list = async (req, res) => {
  const data = await customerService.listCustomers(req.user, req.validated.query);
  res.json({ success: true, data });
};

const listAgents = async (_req, res) => {
  const data = await customerService.listAgents();
  res.json({ success: true, data });
};

const listUnassigned = async (req, res) => {
  const data = await customerService.listUnassignedCustomers(req.validated.query);
  res.json({ success: true, data });
};

const assignAgent = async (req, res) => {
  const data = await customerService.assignAgent(
    req.user,
    req.validated.params.id,
    req.body.agentId,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: req.body.agentId ? "Agent assigned successfully" : "Customer returned to unassigned queue",
    data,
  });
};

const getById = async (req, res) => {
  const data = await customerService.getCustomerById(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const getSensitive = async (req, res) => {
  const data = await customerService.getCustomerSensitiveDetails(req.user, req.validated.params.id, {
    ipAddress: req.ip,
  });
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await customerService.createCustomer(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Customer created successfully",
    data,
  });
};

const update = async (req, res) => {
  const data = await customerService.updateCustomer(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Customer updated successfully",
    data,
  });
};

const remove = async (req, res) => {
  const data = await customerService.deactivateCustomer(
    req.user,
    req.validated.params.id,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Customer deactivated successfully. Active sessions have been revoked.",
    data,
  });
};

const exportCsv = async (req, res) => {
  const rows = await customerService.exportCustomers(req.user, req.validated.query);
  sendCsv(res, "customers-export.csv", rows, [
    { label: "Customer ID", key: "id" },
    { label: "Name", value: (r) => r.user?.name || "" },
    { label: "Email", value: (r) => r.user?.email || "" },
    { label: "Phone", key: "phone" },
    { label: "Address", key: "address" },
    { label: "DOB", key: "dob" },
    { label: "Agent", value: (r) => r.agent?.name || "Unassigned" },
    { label: "Policies Count", value: (r) => r._count?.policies ?? 0 },
    { label: "Active", value: (r) => (r.user?.isActive ? "Yes" : "No") },
  ]);
};

module.exports = {
  list,
  listUnassigned,
  listAgents,
  assignAgent,
  getById,
  getSensitive,
  create,
  update,
  remove,
  exportCsv,
};
