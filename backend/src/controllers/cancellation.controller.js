const cancellationService = require("../services/cancellation.service");

const list = async (req, res) => {
  const data = await cancellationService.listCancellations(req.user, req.validated.query);
  res.json({ success: true, data });
};

const requestFreelook = async (req, res) => {
  const data = await cancellationService.requestFreelookCancellation(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.status(201).json({ success: true, message: "Free-look cancellation submitted", data });
};

const review = async (req, res) => {
  const data = await cancellationService.reviewCancellation(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({ success: true, message: `Cancellation updated to ${data.status}`, data });
};

const payout = async (req, res) => {
  const data = await cancellationService.payoutCancellationRefund(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({ success: true, message: "Free-look refund disbursed", data });
};

const requestUnderwriterCancel = async (req, res) => {
  const data = await cancellationService.requestUnderwriterCancellation(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.status(201).json({
    success: true,
    message: "Underwriter cancellation request submitted for second approval",
    data,
  });
};

module.exports = {
  list,
  requestFreelook,
  requestUnderwriterCancel,
  review,
  payout,
};
