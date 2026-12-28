const express = require("express");
const authController = require("../controllers/auth.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { validate } = require("../middleware/validate.middleware");
const { createAuthLimiter } = require("../middleware/rateLimit.middleware");
const {
  registerSchema,
  loginSchema,
  updateProfileSchema,
  changePasswordSchema,
  acceptInvitationSchema,
} = require("../validators/auth.validator");

const router = express.Router();
const authLimiter = createAuthLimiter();

router.post("/register", authLimiter, validate({ body: registerSchema }), authController.register);
router.post("/login", authLimiter, validate({ body: loginSchema }), authController.login);
router.post(
  "/accept-invitation",
  authLimiter,
  validate({ body: acceptInvitationSchema }),
  authController.acceptInvitation
);

router.get("/me", authenticate, authController.getMe);
router.patch("/me", authenticate, validate({ body: updateProfileSchema }), authController.updateProfile);
router.post(
  "/change-password",
  authenticate,
  validate({ body: changePasswordSchema }),
  authController.changePassword
);
router.post("/logout", authenticate, authController.logout);

module.exports = router;
