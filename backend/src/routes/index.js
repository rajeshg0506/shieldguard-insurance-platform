const express = require("express");
const { checkDatabaseHealth } = require("../config/database");

const authRoutes = require("./auth.routes");
const customerRoutes = require("./customer.routes");
const policyRoutes = require("./policy.routes");
const claimRoutes = require("./claim.routes");
const paymentRoutes = require("./payment.routes");
const documentRoutes = require("./document.routes");
const dashboardRoutes = require("./dashboard.routes");
const planRoutes = require("./plan.routes");
const notificationRoutes = require("./notification.routes");
const auditRoutes = require("./audit.routes");
const adminRoutes = require("./admin.routes");
const proposalRoutes = require("./proposal.routes");
const commissionRoutes = require("./commission.routes");
const quoteRoutes = require("./quote.routes");
const kycRoutes = require("./kyc.routes");
const reconciliationRoutes = require("./reconciliation.routes");
const cancellationRoutes = require("./cancellation.routes");
const endorsementRoutes = require("./endorsement.routes");
const grievanceRoutes = require("./grievance.routes");
const privacyRoutes = require("./privacy.routes");
const publicRoutes = require("./public.routes");

const router = express.Router();

router.get("/health/live", (_req, res) => {
  res.json({
    success: true,
    status: "ok",
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

router.get("/health/ready", async (_req, res) => {
  try {
    const db = await checkDatabaseHealth();
    res.json({
      success: true,
      status: "ready",
      database: db,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({
      success: false,
      status: "degraded",
      database: { status: "down", message: "Database connectivity check failed" },
      timestamp: new Date().toISOString(),
    });
  }
});

router.get("/health", async (_req, res) => {
  let database = { status: "unknown" };
  let healthy = true;
  try {
    database = await checkDatabaseHealth();
  } catch {
    database = { status: "down" };
    healthy = false;
  }

  res.status(healthy ? 200 : 503).json({
    success: healthy,
    status: healthy ? "ok" : "degraded",
    database,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

router.use("/auth", authRoutes);
router.use("/customers", customerRoutes);
router.use("/plans", planRoutes);
router.use("/policies", policyRoutes);
router.use("/claims", claimRoutes);
router.use("/payments", paymentRoutes);
router.use("/documents", documentRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/notifications", notificationRoutes);
router.use("/audit-logs", auditRoutes);
router.use("/admin", adminRoutes);
router.use("/quotes", quoteRoutes);
router.use("/kyc", kycRoutes);
router.use("/proposals", proposalRoutes);
router.use("/commissions", commissionRoutes);
router.use("/reconciliation", reconciliationRoutes);
router.use("/cancellations", cancellationRoutes);
router.use("/endorsements", endorsementRoutes);
router.use("/grievances", grievanceRoutes);
router.use("/privacy", privacyRoutes);
router.use("/public", publicRoutes);

module.exports = router;
