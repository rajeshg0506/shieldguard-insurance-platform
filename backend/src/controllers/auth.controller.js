const authService = require("../services/auth.service");
const adminService = require("../services/admin.service");
const sessionService = require("../services/session.service");
const mfaService = require("../services/mfa.service");
const { getEnv } = require("../config/env");
const { verifyMfaChallengeToken } = require("../utils/session");
const { UnauthorizedError } = require("../utils/errors");
const {
  REFRESH_COOKIE_NAME,
  parseCookies,
  setAuthCookies,
  clearAuthCookies,
} = require("../utils/cookies");

function cookieSecureFlag() {
  try {
    return Boolean(getEnv().cookieSecure);
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

function resolveUserFromChallengeOrAuth(req, expectedPurpose = null) {
  const challengeToken = req.body?.challengeToken;
  if (challengeToken) {
    const decoded = verifyMfaChallengeToken(challengeToken, expectedPurpose);
    return { userId: decoded.userId, viaChallenge: true, challengeJti: decoded.jti || null };
  }
  if (req.user?.id) {
    return { userId: req.user.id, viaChallenge: false, challengeJti: null };
  }
  throw new UnauthorizedError("Authentication or MFA challenge token is required");
}

const register = async (req, res) => {
  const data = await authService.register(req.body, { ipAddress: req.ip });
  res.status(202).json({
    success: true,
    message: data.message,
    data: { accepted: data.accepted },
  });
};

const login = async (req, res) => {
  const result = await authService.login(req.body, {
    ipAddress: req.ip,
    userAgent: req.get("user-agent") || "",
  });

  if (result.mfaEnrollmentRequired) {
    if (result.sessionBundle) {
      setAuthCookies(res, {
        accessToken: result.sessionBundle.accessToken,
        refreshToken: result.sessionBundle.refreshToken,
        csrfToken: result.sessionBundle.csrfToken,
        secure: cookieSecureFlag(),
        refreshMaxAgeMs: result.sessionBundle.refreshMaxAgeMs,
      });
    }
    return res.json({
      success: true,
      message: "MFA enrollment is required for staff accounts (restricted session issued)",
      data: {
        mfaRequired: false,
        mfaEnrollmentRequired: true,
        restrictedSession: true,
        challengeToken: result.challengeToken,
        csrfToken: result.sessionBundle?.csrfToken,
        user: result.user,
      },
    });
  }

  if (result.mfaRequired) {
    return res.json({
      success: true,
      message: "MFA verification code required",
      data: {
        mfaRequired: true,
        mfaEnrollmentRequired: false,
        challengeToken: result.challengeToken,
        user: result.user,
      },
    });
  }

  setAuthCookies(res, {
    accessToken: result.sessionBundle.accessToken,
    refreshToken: result.sessionBundle.refreshToken,
    csrfToken: result.sessionBundle.csrfToken,
    secure: cookieSecureFlag(),
    refreshMaxAgeMs: result.sessionBundle.refreshMaxAgeMs,
  });

  res.json({
    success: true,
    message: "Login successful",
    data: {
      user: result.user,
      csrfToken: result.sessionBundle.csrfToken,
      sessionId: result.sessionBundle.session.id,
    },
  });
};

const refresh = async (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const rawRefresh = cookies[REFRESH_COOKIE_NAME];
  try {
    const rotated = await sessionService.rotateRefreshSession(rawRefresh, {
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || "",
    });
    setAuthCookies(res, {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
      csrfToken: rotated.csrfToken,
      secure: cookieSecureFlag(),
      refreshMaxAgeMs: rotated.refreshMaxAgeMs,
    });
    res.json({
      success: true,
      data: {
        user: authService.sanitizeUser(rotated.user),
        csrfToken: rotated.csrfToken,
        sessionId: rotated.session.id,
      },
    });
  } catch (err) {
    // Fix #1: NEVER clear cookies on benign REFRESH_RACE_RETRY — the winning tab just set fresh cookies!
    if (err?.code !== "REFRESH_RACE_RETRY") {
      clearAuthCookies(res, { secure: cookieSecureFlag() });
    }
    throw err;
  }
};

const listSessions = async (req, res) => {
  const data = await sessionService.listUserSessions(req.user.id, req.sessionId);
  res.json({ success: true, data });
};

const revokeSession = async (req, res) => {
  const data = await sessionService.revokeSessionById(req.user.id, req.validated.params.id, {
    ipAddress: req.ip,
  });
  if (req.validated.params.id === req.sessionId) {
    clearAuthCookies(res, { secure: cookieSecureFlag() });
  }
  res.json({ success: true, message: "Session revoked", data });
};

const mfaStatus = async (req, res) => {
  const data = await mfaService.getMfaStatus(req.user.id);
  res.json({ success: true, data });
};

const mfaEnrollStart = async (req, res) => {
  const { userId } = resolveUserFromChallengeOrAuth(req, "MFA_ENROLL");
  const data = await mfaService.startEnrollment(userId, { ipAddress: req.ip });
  res.json({ success: true, data });
};

const mfaEnrollConfirm = async (req, res) => {
  const { userId, viaChallenge } = resolveUserFromChallengeOrAuth(req, "MFA_ENROLL");
  const { user, recoveryCodes } = await mfaService.confirmEnrollment(userId, req.body.code, {
    ipAddress: req.ip,
  });

  if (viaChallenge || req.isMfaEnrollOnly) {
    if (req.sessionId) {
      await sessionService.revokeSessionById(userId, req.sessionId, { ipAddress: req.ip }).catch(() => {});
    }
    const bundle = await sessionService.createSession(user, {
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || "",
      mfaVerified: true,
    });
    setAuthCookies(res, {
      accessToken: bundle.accessToken,
      refreshToken: bundle.refreshToken,
      csrfToken: bundle.csrfToken,
      secure: cookieSecureFlag(),
      refreshMaxAgeMs: bundle.refreshMaxAgeMs,
    });
    return res.json({
      success: true,
      message: "MFA enrolled successfully. Save your recovery codes now — they will not be shown again.",
      data: {
        user: authService.sanitizeUser(user),
        recoveryCodes,
        csrfToken: bundle.csrfToken,
      },
    });
  }

  res.json({
    success: true,
    message: "MFA enrolled successfully. Save your recovery codes now.",
    data: { recoveryCodes },
  });
};

const mfaVerify = async (req, res) => {
  const { userId, challengeJti } = resolveUserFromChallengeOrAuth(req, "MFA_VERIFY");
  const { user, usedRecoveryCode } = await mfaService.verifyTotpOrRecovery(userId, req.body.code, {
    ipAddress: req.ip,
    challengeJti,
  });
  const bundle = await sessionService.createSession(user, {
    ipAddress: req.ip,
    userAgent: req.get("user-agent") || "",
    mfaVerified: true,
  });
  setAuthCookies(res, {
    accessToken: bundle.accessToken,
    refreshToken: bundle.refreshToken,
    csrfToken: bundle.csrfToken,
    secure: cookieSecureFlag(),
    refreshMaxAgeMs: bundle.refreshMaxAgeMs,
  });
  res.json({
    success: true,
    message: usedRecoveryCode
      ? "Signed in using single-use recovery code. Consider regenerating codes in Settings."
      : "MFA verification successful",
    data: {
      user: authService.sanitizeUser(user),
      usedRecoveryCode,
      csrfToken: bundle.csrfToken,
      sessionId: bundle.session.id,
    },
  });
};

const mfaRegenerateRecovery = async (req, res) => {
  const data = await mfaService.regenerateRecoveryCodes(req.user.id, { ipAddress: req.ip });
  res.json({
    success: true,
    message: "New recovery codes generated. Previous unused codes are now invalid.",
    data,
  });
};

const requestVerifyEmail = async (req, res) => {
  const result = await authService.requestEmailVerification(
    req.body?.email || null,
    req.user?.id || null,
    { ipAddress: req.ip }
  );
  res.status(202).json({ success: true, message: result.message });
};

const confirmVerifyEmail = async (req, res) => {
  const result = await authService.confirmEmailVerification(req.body.token, {
    ipAddress: req.ip,
  });
  res.json({ success: true, message: result.message });
};

const forgotPassword = async (req, res) => {
  const result = await authService.requestPasswordReset(req.body.email, {
    ipAddress: req.ip,
  });
  res.status(202).json({ success: true, message: result.message });
};

const resetPassword = async (req, res) => {
  const result = await authService.confirmPasswordReset(req.body, {
    ipAddress: req.ip,
  });
  clearAuthCookies(res, { secure: cookieSecureFlag() });
  res.json({ success: true, message: result.message });
};

const getMe = async (req, res) => {
  const user = await authService.getMe(req.user.id);
  res.json({
    success: true,
    data: user,
  });
};

const updateProfile = async (req, res) => {
  const user = await authService.updateProfile(req.user.id, req.body, {
    ipAddress: req.ip,
  });
  res.json({
    success: true,
    message: "Profile updated successfully",
    data: user,
  });
};

const changePassword = async (req, res) => {
  const result = await authService.changePassword(req.user.id, req.body, {
    ipAddress: req.ip,
  });
  clearAuthCookies(res, { secure: cookieSecureFlag() });
  res.json({
    success: true,
    message: result.message,
  });
};

const logout = async (req, res) => {
  const result = await authService.logout(req.user.id, req.sessionId, { ipAddress: req.ip });
  clearAuthCookies(res, { secure: cookieSecureFlag() });
  res.json({
    success: true,
    message: result.message,
  });
};

const logoutAll = async (req, res) => {
  const result = await authService.logoutAll(req.user.id, { ipAddress: req.ip });
  clearAuthCookies(res, { secure: cookieSecureFlag() });
  res.json({
    success: true,
    message: result.message,
    data: { revokedCount: result.revokedCount },
  });
};

const acceptInvitationMfaStart = async (req, res) => {
  const data = await adminService.startInvitationMfa(req.body.token, { ipAddress: req.ip });
  res.json({ success: true, data });
};

const acceptInvitation = async (req, res) => {
  const user = await adminService.acceptInvitation(req.body, { ipAddress: req.ip });
  res.status(201).json({
    success: true,
    message: user.totpEnabled
      ? "Invitation accepted with MFA enabled. Save your recovery codes now — they are shown only once."
      : "Invitation accepted. Sign in to enroll mandatory TOTP MFA.",
    data: { user },
  });
};

module.exports = {
  register,
  login,
  refresh,
  listSessions,
  revokeSession,
  mfaStatus,
  mfaEnrollStart,
  mfaEnrollConfirm,
  mfaVerify,
  mfaRegenerateRecovery,
  requestVerifyEmail,
  confirmVerifyEmail,
  forgotPassword,
  resetPassword,
  acceptInvitationMfaStart,
  acceptInvitation,
  getMe,
  updateProfile,
  changePassword,
  logout,
  logoutAll,
};
