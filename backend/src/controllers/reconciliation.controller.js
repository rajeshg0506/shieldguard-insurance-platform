const reconciliationService = require("../services/reconciliation.service");

const listRuns = async (_req, res) => {
  const data = await reconciliationService.listReconciliationRuns(20);
  res.json({ success: true, data });
};

const runNow = async (req, res) => {
  const data = await reconciliationService.runDailyReconciliation(req.user.id, new Date());
  res.status(201).json({
    success: true,
    message: data.mismatchCount > 0 ? "Reconciliation completed with mismatches" : "Reconciliation clean",
    data,
  });
};

const resolve = async (req, res) => {
  const note = String(req.body?.resolutionNote || "").trim();
  const data = await reconciliationService.resolveMismatch(
    req.user,
    req.validated.params.id,
    note || "Resolved by Finance",
    { ipAddress: req.ip }
  );
  res.json({ success: true, message: "Mismatch resolved", data });
};

module.exports = {
  listRuns,
  runNow,
  resolve,
};
