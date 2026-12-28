const privacyService = require("../services/privacy.service");

const notice = async (_req, res) => {
  const data = await privacyService.getPrivacyNotice();
  res.json({ success: true, data });
};

const listConsents = async (req, res) => {
  const data = await privacyService.listMyConsents(req.user);
  res.json({ success: true, data });
};

const updateConsent = async (req, res) => {
  const data = await privacyService.updateMyConsent(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.json({ success: true, message: "Consent preference updated", data });
};

const exportData = async (req, res) => {
  const data = await privacyService.exportMyData(req.user, {
    ipAddress: req.ip,
  });
  res.json({ success: true, data });
};

const requestErasure = async (req, res) => {
  const data = await privacyService.createErasureRequest(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Erasure request submitted for independent review",
    data,
  });
};

const myRequests = async (req, res) => {
  const data = await privacyService.listMyPrivacyRequests(req.user);
  res.json({ success: true, data });
};

const listAllRequests = async (req, res) => {
  const data = await privacyService.listAllPrivacyRequests(req.validated.query);
  res.json({ success: true, data });
};

const reviewRequest = async (req, res) => {
  const data = await privacyService.reviewPrivacyRequest(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({ success: true, message: "Privacy request updated", data });
};

module.exports = {
  notice,
  listConsents,
  updateConsent,
  exportData,
  requestErasure,
  myRequests,
  listAllRequests,
  reviewRequest,
};
