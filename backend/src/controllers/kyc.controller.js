const kycService = require("../services/kyc.service");

const list = async (req, res) => {
  const data = await kycService.listKycRecords(req.user, req.validated.query);
  res.json({ success: true, data });
};

const getByCustomer = async (req, res) => {
  const data = await kycService.getCustomerKyc(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const submit = async (req, res) => {
  const data = await kycService.submitKyc(req.user, req.body, { ipAddress: req.ip });
  res.status(201).json({ success: true, message: "KYC submitted for verification", data });
};

const review = async (req, res) => {
  const data = await kycService.reviewKyc(req.user, req.validated.params.id, req.body, {
    ipAddress: req.ip,
  });
  res.json({ success: true, message: `KYC ${data.status.toLowerCase()}`, data });
};

module.exports = {
  list,
  getByCustomer,
  submit,
  review,
};
