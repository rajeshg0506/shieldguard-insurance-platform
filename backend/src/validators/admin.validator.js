const { z } = require("zod");
const { STAFF_ROLES } = require("../auth/permissions");
const { paginationQuerySchema } = require("../validators/common.validator");

const staffRoleEnum = z.enum(STAFF_ROLES);

const listUsersQuerySchema = paginationQuerySchema.extend({
  role: z.enum([...STAFF_ROLES, "CUSTOMER"]).optional(),
  isActive: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

const updateUserStatusSchema = z
  .object({
    isActive: z.boolean(),
  })
  .strict();

const updateUserRoleSchema = z
  .object({
    role: staffRoleEnum,
  })
  .strict();

const createInvitationSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Valid email address is required").max(180),
    name: z.string().trim().min(2).max(120),
    role: staffRoleEnum,
    expiresInHours: z.coerce.number().int().min(1).max(168).default(48),
  })
  .strict();

const updateConfigSchema = z
  .object({
    value: z.union([z.string(), z.number(), z.boolean()]).transform((v) => String(v)),
  })
  .strict();

const configKeyParamSchema = z.object({
  key: z.string().trim().min(2).max(100).regex(/^[a-z0-9._-]+$/),
});

module.exports = {
  listUsersQuerySchema,
  updateUserStatusSchema,
  updateUserRoleSchema,
  createInvitationSchema,
  updateConfigSchema,
  configKeyParamSchema,
};
