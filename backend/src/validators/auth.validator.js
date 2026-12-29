const { z } = require("zod");
const { dateInputSchema } = require("./common.validator");
const { checkPasswordStrength } = require("../utils/passwordPolicy");

const MAX_PASSWORD_BYTES = 72;

const passwordMaxBytesRefine = (val) => Buffer.byteLength(val, "utf8") <= MAX_PASSWORD_BYTES;

const strongPasswordSchema = z
  .string()
  .min(12, "Password must be at least 12 characters")
  .max(MAX_PASSWORD_BYTES, `Password must not exceed ${MAX_PASSWORD_BYTES} bytes`)
  .superRefine((val, ctx) => {
    const check = checkPasswordStrength(val);
    if (!check.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: check.message,
      });
    }
  });

const registerSchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(120),
    email: z.string().trim().toLowerCase().email("Valid email address is required").max(180),
    password: strongPasswordSchema,
    phone: z.string().trim().min(7, "Phone number must be at least 7 characters").max(30),
    dob: dateInputSchema.refine((d) => d < new Date(), {
      message: "Date of birth must be in the past",
    }),
    address: z.string().trim().min(5, "Address must be at least 5 characters").max(300),
    emergencyContact: z.string().trim().max(120).optional().nullable(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const check = checkPasswordStrength(data.password, { email: data.email, name: data.name });
    if (!check.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["password"], message: check.message });
    }
  });

const loginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Valid email address is required"),
    password: z
      .string()
      .min(1, "Password is required")
      .refine(passwordMaxBytesRefine, {
        message: `Password must not exceed ${MAX_PASSWORD_BYTES} bytes in UTF-8`,
      }),
  })
  .strict();

const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    phone: z.string().trim().min(7).max(30).optional(),
    address: z.string().trim().min(5).max(300).optional(),
    emergencyContact: z.string().trim().max(120).optional().nullable(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, "Current password is required")
      .refine(passwordMaxBytesRefine, {
        message: `Password must not exceed ${MAX_PASSWORD_BYTES} bytes in UTF-8`,
      }),
    newPassword: strongPasswordSchema,
  })
  .strict()
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: "New password must differ from current password",
    path: ["newPassword"],
  });

const acceptInvitationSchema = z
  .object({
    token: z.string().trim().min(32, "Valid invitation token is required").max(256),
    name: z.string().trim().min(2).max(120).optional(),
    password: strongPasswordSchema,
    totpCode: z.string().trim().regex(/^\d{6}$/, "Enter a valid 6-digit TOTP code").optional(),
  })
  .strict();

const mfaChallengeSchema = z
  .object({
    challengeToken: z.string().trim().min(20).max(2048).optional(),
  })
  .strict();

const mfaVerifySchema = z
  .object({
    challengeToken: z.string().trim().min(20).max(2048).optional(),
    code: z.string().trim().min(6, "Enter a 6-digit code or recovery code").max(32),
  })
  .strict();

const emailRequestSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Valid email address is required").max(180).optional(),
  })
  .strict();

const tokenOnlySchema = z
  .object({
    token: z.string().trim().min(32, "Valid token is required").max(256),
  })
  .strict();

const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(32, "Valid reset token is required").max(256),
    newPassword: strongPasswordSchema,
  })
  .strict();

const sessionIdParamSchema = z.object({
  id: z.string().uuid("Valid session id is required"),
});

module.exports = {
  MAX_PASSWORD_BYTES,
  strongPasswordSchema,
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
};
