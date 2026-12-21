const express = require("express");
const notificationController = require("../controllers/notification.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");

const router = express.Router();

router.use(authenticate);

router.get("/", notificationController.list);
router.patch("/read-all", notificationController.markAllRead);
router.patch(
  "/:id/read",
  validate({ params: idParamSchema }),
  notificationController.markRead
);

module.exports = router;
