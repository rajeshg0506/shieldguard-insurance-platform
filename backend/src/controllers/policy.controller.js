const policyService = require("../services/policy.service");
const cisService = require("../services/cis.service");
const { generateCisPdf, generatePolicyCertificatePdf, sendPdf } = require("../utils/pdf");
const { sendCsv } = require("../utils/csv");

const list = async (req, res) => {
  const data = await policyService.listPolicies(req.user, req.validated.query);
  res.json({ success: true, data });
};

const expiring = async (req, res) => {
  const data = await policyService.getExpiringPolicies(req.user, req.validated.query.days);
  res.json({ success: true, data });
};

const getById = async (req, res) => {
  const data = await policyService.getPolicyById(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await policyService.createPolicy(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Policy created successfully",
    data,
  });
};

const update = async (req, res) => {
  const data = await policyService.updatePolicy(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Policy updated successfully",
    data,
  });
};

const renewalPreview = async (req, res) => {
  const data = await policyService.getRenewalPreview(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const renew = async (req, res) => {
  const data = await policyService.renewPolicy(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.status(201).json({
    success: true,
    message: "Policy renewed successfully",
    data,
  });
};

const revive = async (req, res) => {
  const data = await policyService.revivePolicy(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Policy revival initiated (pending payment)",
    data,
  });
};

const getSchedule = async (req, res) => {
  const data = await policyService.getPolicySchedule(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const getNominees = async (req, res) => {
  const data = await policyService.getPolicyNominees(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const putNominees = async (req, res) => {
  const data = await policyService.replacePolicyNominees(
    req.user,
    req.validated.params.id,
    req.body.nominees,
    { ipAddress: req.ip }
  );
  res.json({ success: true, message: "Nominees updated", data });
};

const cancel = async (req, res) => {
  const data = await policyService.cancelPolicy(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.status(202).json({
    success: true,
    message: "Policy cancellation request submitted for independent underwriter review",
    data,
  });
};

const createChangeRequest = async (req, res) => {
  const data = await policyService.createPolicyChangeRequest(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.status(201).json({
    success: true,
    message: "Policy change request submitted for independent review",
    data,
  });
};

const listChangeRequests = async (req, res) => {
  const data = await policyService.listPolicyChangeRequests(req.user, req.validated.query);
  res.json({ success: true, data });
};

const reviewChangeRequest = async (req, res) => {
  const data = await policyService.reviewPolicyChangeRequest(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: `Policy change request ${req.body.decision.toLowerCase()}`,
    data,
  });
};

const downloadCertificate = async (req, res) => {
  const policy = await policyService.getPolicyById(req.user, req.validated.params.id);
  const buffer = await generatePolicyCertificatePdf(policy);
  sendPdf(res, `policy-${policy.policyNumber}.pdf`, buffer);
};

const getCis = async (req, res) => {
  const policy = await policyService.getPolicyById(req.user, req.validated.params.id);
  const cis = await cisService.buildCustomerInformationSheet(policy);
  res.json({ success: true, data: cis });
};

const downloadCisPdf = async (req, res) => {
  const policy = await policyService.getPolicyById(req.user, req.validated.params.id);
  const cis = await cisService.buildCustomerInformationSheet(policy);
  const buffer = await generateCisPdf(cis);
  sendPdf(res, `cis-${policy.policyNumber}.pdf`, buffer);
};

const exportCsv = async (req, res) => {
  const rows = await policyService.exportPolicies(req.user, req.validated.query);
  sendCsv(res, "policies-export.csv", rows, [
    { label: "Policy Number", key: "policyNumber" },
    { label: "Customer", value: (r) => r.customer?.user?.name || "" },
    { label: "Email", value: (r) => r.customer?.user?.email || "" },
    { label: "Type", key: "policyType" },
    { label: "Plan", value: (r) => r.plan?.name || "Custom" },
    { label: "Coverage Amount", key: "coverageAmount" },
    { label: "Premium Amount", key: "premiumAmount" },
    { label: "Deductible", key: "deductible" },
    { label: "Billing Cycle", key: "billingCycle" },
    { label: "Start Date", key: "startDate" },
    { label: "End Date", key: "endDate" },
    { label: "Status", key: "status" },
  ]);
};

module.exports = {
  list,
  expiring,
  getById,
  create,
  update,
  renewalPreview,
  renew,
  revive,
  getSchedule,
  getNominees,
  putNominees,
  cancel,
  createChangeRequest,
  listChangeRequests,
  reviewChangeRequest,
  downloadCertificate,
  getCis,
  downloadCisPdf,
  exportCsv,
};
