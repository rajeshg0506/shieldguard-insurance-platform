const proposalService = require("../services/proposal.service");
const policyService = require("../services/policy.service");

const list = async (req, res) => {
  const data = await proposalService.listProposals(req.user, req.validated.query);
  res.json({ success: true, data });
};

const getById = async (req, res) => {
  const data = await proposalService.getProposalById(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await proposalService.createProposal(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Proposal submitted for underwriting review",
    data,
  });
};

const review = async (req, res) => {
  const data = await proposalService.reviewProposal(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: `Proposal updated to ${data.status}`,
    data,
  });
};

const issuePolicy = async (req, res) => {
  const data = await policyService.createPolicy(
    req.user,
    {
      proposalId: req.validated.params.id,
      ...(req.body?.startDate ? { startDate: new Date(req.body.startDate) } : {}),
      ...(req.body?.notes ? { notes: String(req.body.notes).slice(0, 1000) } : {}),
    },
    { ipAddress: req.ip }
  );
  res.status(201).json({
    success: true,
    message: "Policy issued in PENDING_PAYMENT status",
    data,
  });
};

module.exports = {
  list,
  getById,
  create,
  review,
  issuePolicy,
};
