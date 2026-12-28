const express = require("express");
const quoteController = require("../controllers/quote.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listQuotesQuerySchema,
  createQuoteSchema,
  listAddOnsQuerySchema,
} = require("../validators/quote.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/add-ons",
  requirePermission("plan:read"),
  validate({ query: listAddOnsQuerySchema }),
  quoteController.listAddOns
);
router.get(
  "/",
  requirePermission("quote:read"),
  validate({ query: listQuotesQuerySchema }),
  quoteController.list
);
router.post(
  "/",
  requirePermission("quote:create"),
  validate({ body: createQuoteSchema }),
  quoteController.create
);
router.get(
  "/:id",
  requirePermission("quote:read"),
  validate({ params: idParamSchema }),
  quoteController.getById
);

module.exports = router;
