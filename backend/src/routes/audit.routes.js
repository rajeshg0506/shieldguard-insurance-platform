const express = require("express");
const auditController = require("../controllers/audit.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { authorize } = require("../middleware/role.middleware");

const router = express.Router();

router.use(authenticate, authorize("ADMIN"));

router.get("/", auditController.list);

module.exports = router;
