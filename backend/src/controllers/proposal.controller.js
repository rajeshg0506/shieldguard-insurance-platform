const proposalService = require("../services/proposal.service");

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

module.exports = {
  list,
  getById,
  create,
  review,
};
