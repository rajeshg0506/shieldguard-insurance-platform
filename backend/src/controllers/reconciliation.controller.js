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

const proposeResolution = async (req, res) => {
  const action = String(req.body?.action || "").toUpperCase();
  const note = String(req.body?.note || "").trim();
  const data = await reconciliationService.proposeMismatchResolution(
    req.user,
    req.validated.params.id,
    { action, note },
    { ipAddress: req.ip }
  );
  res.json({ success: true, message: "Resolution proposal submitted for second Finance approval", data });
};

const approveResolution = async (req, res) => {
  const decision = String(req.body?.decision || "").toUpperCase();
  const note = String(req.body?.note || "").trim();
  const data = await reconciliationService.approveMismatchResolution(
    req.user,
    req.validated.params.id,
    { decision, note },
    { ipAddress: req.ip }
  );
  res.json({ success: true, message: `Resolution ${decision.toLowerCase()}d`, data });
};

module.exports = {
  listRuns,
  runNow,
  resolve,
  proposeResolution,
  approveResolution,
};
