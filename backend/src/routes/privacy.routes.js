const express = require("express");
const privacyController = require("../controllers/privacy.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  updateConsentSchema,
  createErasureRequestSchema,
  listPrivacyRequestsQuerySchema,
  reviewPrivacyRequestSchema,
} = require("../validators/privacy.validator");

const router = express.Router();

// Public privacy notice (no auth required)
router.get("/notice", privacyController.notice);

// Authenticated self-service privacy endpoints
router.use(authenticate);

router.get("/consents", requirePermission("privacy:self"), privacyController.listConsents);
router.put(
  "/consents",
  requirePermission("privacy:self"),
  validate({ body: updateConsentSchema }),
  privacyController.updateConsent
);
router.post("/export", requirePermission("privacy:self"), privacyController.exportData);
router.get("/export", requirePermission("privacy:self"), privacyController.exportData);
router.get("/requests/me", requirePermission("privacy:self"), privacyController.myRequests);
router.post(
  "/erasure",
  requirePermission("privacy:self"),
  validate({ body: createErasureRequestSchema }),
  privacyController.requestErasure
);

// Admin governance endpoints (maker-checker enforced in service)
router.get(
  "/requests",
  requirePermission("privacy:admin"),
  validate({ query: listPrivacyRequestsQuerySchema }),
  privacyController.listAllRequests
);
router.patch(
  "/requests/:id/review",
  requirePermission("privacy:admin"),
  validate({ params: idParamSchema, body: reviewPrivacyRequestSchema }),
  privacyController.reviewRequest
);

module.exports = router;
