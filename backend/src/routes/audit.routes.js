const express = require("express");
const auditController = require("../controllers/audit.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");

const router = express.Router();

router.use(authenticate, requirePermission("audit:read"));

router.get("/", auditController.list);

module.exports = router;
