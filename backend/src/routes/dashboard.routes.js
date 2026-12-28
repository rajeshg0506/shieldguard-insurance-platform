const express = require("express");
const dashboardController = require("../controllers/dashboard.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("dashboard:read"), dashboardController.getStats);
router.get("/customer", requirePermission("dashboard:customer"), dashboardController.getCustomer);
router.get("/agent", requirePermission("dashboard:agent"), dashboardController.getAgent);
router.get("/underwriter", requirePermission("dashboard:underwriter"), dashboardController.getUnderwriter);
router.get("/claims-officer", requirePermission("dashboard:claims_officer"), dashboardController.getClaimsOfficer);
router.get("/finance", requirePermission("dashboard:finance"), dashboardController.getFinance);
router.get("/admin", requirePermission("dashboard:admin"), dashboardController.getAdmin);

module.exports = router;
