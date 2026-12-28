const claimService = require("../services/claim.service");
const { generateClaimSummaryPdf, sendPdf } = require("../utils/pdf");
const { sendCsv } = require("../utils/csv");

const list = async (req, res) => {
  const data = await claimService.listClaims(req.user, req.validated.query);
  res.json({ success: true, data });
};

const getById = async (req, res) => {
  const data = await claimService.getClaimById(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await claimService.createClaim(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Claim submitted successfully",
    data,
  });
};

const review = async (req, res) => {
  const data = await claimService.reviewClaim(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: `Claim updated to ${data.status}`,
    data,
  });
};

const payout = async (req, res) => {
  const data = await claimService.payoutClaim(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Claim payout recorded",
    data,
  });
};

const history = async (req, res) => {
  const data = await claimService.getClaimHistory(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const requestDocument = async (req, res) => {
  const data = await claimService.createDocumentRequest(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.status(201).json({ success: true, message: "Document request created", data });
};

const fulfillDocument = async (req, res) => {
  const claimId = Number(req.params.id);
  const reqId = Number(req.params.reqId);
  const data = await claimService.fulfillDocumentRequest(req.user, claimId, reqId, req.body, {
    ipAddress: req.ip,
  });
  res.json({ success: true, message: "Requested document submitted", data });
};

const close = async (req, res) => {
  const data = await claimService.closeClaim(req.user, req.validated.params.id, req.body, {
    ipAddress: req.ip,
  });
  res.json({ success: true, message: "Claim closed", data });
};

const downloadSummary = async (req, res) => {
  const claim = await claimService.getClaimById(req.user, req.validated.params.id);
  const buffer = await generateClaimSummaryPdf(claim);
  sendPdf(res, `claim-${claim.claimNumber}.pdf`, buffer);
};

const exportCsv = async (req, res) => {
  const rows = await claimService.exportClaims(req.user, req.validated.query);
  sendCsv(res, "claims-export.csv", rows, [
    { label: "Claim Number", key: "claimNumber" },
    { label: "Policy Number", value: (r) => r.policy?.policyNumber || "" },
    { label: "Customer", value: (r) => r.policy?.customer?.user?.name || "" },
    { label: "Claim Amount", key: "claimAmount" },
    { label: "Approved Amount", key: "approvedAmount" },
    { label: "Status", key: "status" },
    { label: "Incident Date", key: "incidentDate" },
    { label: "Submission Date", key: "submissionDate" },
    { label: "Reviewed By", value: (r) => r.reviewedBy?.name || "" },
    { label: "Reason", key: "reason" },
  ]);
};

module.exports = {
  list,
  getById,
  history,
  create,
  review,
  requestDocument,
  fulfillDocument,
  payout,
  close,
  downloadSummary,
  exportCsv,
};
