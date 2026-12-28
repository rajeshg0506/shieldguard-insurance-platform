const { z } = require("zod");
const { dateInputSchema, paginationQuerySchema } = require("./common.validator");

const listCustomersQuerySchema = paginationQuerySchema.extend({
  agentId: z.coerce.number().int().positive().optional(),
  isActive: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

const createCustomerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(180),
  password: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Za-z]/, "Password must contain at least one letter")
    .regex(/[0-9]/, "Password must contain at least one number"),
  phone: z.string().trim().min(7).max(30),
  dob: dateInputSchema.refine((d) => d < new Date(), {
    message: "Date of birth must be in the past",
  }),
  address: z.string().trim().min(5).max(300),
  emergencyContact: z.string().trim().max(120).optional().nullable(),
  nationalId: z.string().trim().max(60).optional().nullable(),
  agentId: z.coerce.number().int().positive().optional().nullable(),
});

const updateCustomerSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    phone: z.string().trim().min(7).max(30).optional(),
    dob: dateInputSchema
      .refine((d) => d < new Date(), { message: "Date of birth must be in the past" })
      .optional(),
    address: z.string().trim().min(5).max(300).optional(),
    emergencyContact: z.string().trim().max(120).optional().nullable(),
    nationalId: z.string().trim().max(60).optional().nullable(),
    agentId: z.coerce.number().int().positive().optional().nullable(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one field must be provided",
  });

const assignAgentSchema = z
  .object({
    agentId: z.coerce.number().int().positive().nullable(),
  })
  .strict();

module.exports = {
  listCustomersQuerySchema,
  createCustomerSchema,
  updateCustomerSchema,
  assignAgentSchema,
};
