const express = require("express");
const authController = require("../controllers/auth.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireCsrfIfCookieAuth } = require("../middleware/csrf.middleware");
const { validate } = require("../middleware/validate.middleware");
const { createAuthLimiter, createLoginPairLimiter, createFailClosedAuthLimiter, createInvitationMfaLimiter } = require("../middleware/rateLimit.middleware");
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
const loginPairLimiter = createLoginPairLimiter();
const strictAuthLimiter = createFailClosedAuthLimiter({ prefix: "auth-strict" });
const inviteMfaLimiter = createInvitationMfaLimiter();

function optionalAuthenticate(req, res, next) {
  if (req.body?.challengeToken) return next();
  return authenticate(req, res, next);
}

router.post("/register", authLimiter, validate({ body: registerSchema }), authController.register);
router.post("/login", authLimiter, loginPairLimiter, validate({ body: loginSchema }), authController.login);
router.post("/refresh", authLimiter, requireCsrfIfCookieAuth, authController.refresh);
router.post(
  "/accept-invitation/mfa-start",
  inviteMfaLimiter,
  validate({ body: tokenOnlySchema }),
  authController.acceptInvitationMfaStart
);
router.post(
  "/accept-invitation",
  authLimiter,
  validate({ body: acceptInvitationSchema }),
  authController.acceptInvitation
);

// MFA challenge/enrollment endpoints (fail-closed limiter; supports restricted enrollment session or challengeToken)
router.post(
  "/mfa/enroll/start",
  strictAuthLimiter,
  optionalAuthenticate,
  requireCsrfIfCookieAuth,
  validate({ body: mfaChallengeSchema }),
  authController.mfaEnrollStart
);
router.post(
  "/mfa/enroll/confirm",
  strictAuthLimiter,
  optionalAuthenticate,
  requireCsrfIfCookieAuth,
  validate({ body: mfaVerifySchema }),
  authController.mfaEnrollConfirm
);
router.post(
  "/mfa/verify",
  strictAuthLimiter,
  validate({ body: mfaVerifySchema }),
  authController.mfaVerify
);

// Email verification & single-use password reset (fail-closed on reset routes)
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
  strictAuthLimiter,
  validate({ body: emailRequestSchema }),
  authController.forgotPassword
);
router.post(
  "/reset-password",
  strictAuthLimiter,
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
