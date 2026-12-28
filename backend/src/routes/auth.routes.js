const express = require("express");
const authController = require("../controllers/auth.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireCsrfIfCookieAuth } = require("../middleware/csrf.middleware");
const { validate } = require("../middleware/validate.middleware");
const { createAuthLimiter } = require("../middleware/rateLimit.middleware");
const {
  registerSchema,
  loginSchema,
  updateProfileSchema,
  changePasswordSchema,
  acceptInvitationSchema,
  mfaChallengeSchema,
  mfaVerifySchema,
  emailRequestSchema,
  tokenOnlySchema,
  resetPasswordSchema,
  sessionIdParamSchema,
} = require("../validators/auth.validator");

const router = express.Router();
const authLimiter = createAuthLimiter();

router.post("/register", authLimiter, validate({ body: registerSchema }), authController.register);
router.post("/login", authLimiter, validate({ body: loginSchema }), authController.login);
router.post("/refresh", authLimiter, requireCsrfIfCookieAuth, authController.refresh);
router.post(
  "/accept-invitation",
  authLimiter,
  validate({ body: acceptInvitationSchema }),
  authController.acceptInvitation
);

// MFA challenge endpoints (accepted with short-lived challengeToken before full session cookies exist)
router.post("/mfa/enroll/start", authLimiter, validate({ body: mfaChallengeSchema }), authController.mfaEnrollStart);
router.post("/mfa/enroll/confirm", authLimiter, validate({ body: mfaVerifySchema }), authController.mfaEnrollConfirm);
router.post("/mfa/verify", authLimiter, validate({ body: mfaVerifySchema }), authController.mfaVerify);

// Email verification & single-use password reset
router.post(
  "/verify-email/request",
  authLimiter,
  validate({ body: emailRequestSchema }),
  authController.requestVerifyEmail
);
router.post(
  "/verify-email/confirm",
  authLimiter,
  validate({ body: tokenOnlySchema }),
  authController.confirmVerifyEmail
);
router.post(
  "/forgot-password",
  authLimiter,
  validate({ body: emailRequestSchema }),
  authController.forgotPassword
);
router.post(
  "/reset-password",
  authLimiter,
  validate({ body: resetPasswordSchema }),
  authController.resetPassword
);

// Authenticated endpoints
router.get("/me", authenticate, authController.getMe);
router.patch("/me", authenticate, requireCsrfIfCookieAuth, validate({ body: updateProfileSchema }), authController.updateProfile);
router.post(
  "/change-password",
  authenticate,
  requireCsrfIfCookieAuth,
  validate({ body: changePasswordSchema }),
  authController.changePassword
);
router.get("/sessions", authenticate, authController.listSessions);
router.delete(
  "/sessions/:id",
  authenticate,
  requireCsrfIfCookieAuth,
  validate({ params: sessionIdParamSchema }),
  authController.revokeSession
);
router.get("/mfa/status", authenticate, authController.mfaStatus);
router.post(
  "/mfa/recovery-codes/regenerate",
  authenticate,
  requireCsrfIfCookieAuth,
  authController.mfaRegenerateRecovery
);
router.post("/logout", authenticate, requireCsrfIfCookieAuth, authController.logout);
router.post("/logout-all", authenticate, requireCsrfIfCookieAuth, authController.logoutAll);

module.exports = router;
