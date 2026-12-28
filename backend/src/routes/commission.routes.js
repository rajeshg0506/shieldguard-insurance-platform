const express = require("express");
const commissionController = require("../controllers/commission.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");

const router = express.Router();

router.use(authenticate);
router.get("/", requirePermission("commission:read"), commissionController.list);

module.exports = router;
