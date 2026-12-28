const express = require("express");
const dashboardController = require("../controllers/dashboard.controller");
const { authenticate } = require("../middleware/auth.middleware");

const { requirePermission } = require("../auth/permissions");

const router = express.Router();

router.use(authenticate);

router.get("/", requirePermission("dashboard:read"), dashboardController.getStats);

module.exports = router;
