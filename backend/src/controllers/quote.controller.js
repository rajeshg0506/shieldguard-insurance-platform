const pricingService = require("../services/pricing.service");

const listAddOns = async (req, res) => {
  const data = await pricingService.listAddOns(req.validated.query.policyType);
  res.json({ success: true, data });
};

const list = async (req, res) => {
  const data = await pricingService.listQuotes(req.user, req.validated.query);
  res.json({ success: true, data });
};

const getById = async (req, res) => {
  const data = await pricingService.getQuoteById(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await pricingService.calculateAndSaveQuote(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Quote calculated and saved",
    data,
  });
};

module.exports = {
  listAddOns,
  list,
  getById,
  create,
};
