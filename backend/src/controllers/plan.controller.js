const planService = require("../services/plan.service");

const list = async (req, res) => {
  const data = await planService.listPlans(req.validated.query, req.user);
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await planService.createPlan(req.body, req.user, { ipAddress: req.ip });
  res.status(201).json({
    success: true,
    message: "Policy plan created successfully",
    data,
  });
};

const update = async (req, res) => {
  const data = await planService.updatePlan(
    req.validated.params.id,
    req.body,
    req.user,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Policy plan updated successfully",
    data,
  });
};

const quote = async (req, res) => {
  const data = await planService.calculateQuote(req.body);
  res.json({ success: true, data });
};

module.exports = {
  list,
  create,
  update,
  quote,
};
