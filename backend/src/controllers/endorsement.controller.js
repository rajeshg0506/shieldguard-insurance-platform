const endorsementService = require("../services/endorsement.service");

const list = async (req, res) => {
  const data = await endorsementService.listEndorsements(req.user, req.validated.query);
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await endorsementService.createEndorsementRequest(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Endorsement request submitted for Underwriter review",
    data,
  });
};

const review = async (req, res) => {
  const data = await endorsementService.reviewEndorsement(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message:
      req.body.status === "APPROVED"
        ? "Endorsement approved and applied"
        : "Endorsement rejected",
    data,
  });
};

module.exports = {
  list,
  create,
  review,
};
