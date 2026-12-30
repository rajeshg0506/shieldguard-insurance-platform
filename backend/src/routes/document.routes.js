const express = require("express");
const documentController = require("../controllers/document.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requirePermission } = require("../auth/permissions");
const { validate } = require("../middleware/validate.middleware");
const { uploadSingleDocument } = require("../middleware/upload.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listDocumentsQuerySchema,
  uploadDocumentBodySchema,
  legalHoldBodySchema,
} = require("../validators/document.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  requirePermission("document:read"),
  validate({ query: listDocumentsQuerySchema }),
  documentController.list
);
router.post(
  "/",
  requirePermission("document:upload"),
  uploadSingleDocument,
  validate({ body: uploadDocumentBodySchema }),
  documentController.upload
);
router.get(
  "/deleted",
  requirePermission("document:read_deleted"),
  validate({ query: listDocumentsQuerySchema }),
  documentController.listDeleted
);
router.get(
  "/deleted/:id/download",
  requirePermission("document:read_deleted"),
  validate({ params: idParamSchema }),
  documentController.downloadDeleted
);
router.patch(
  "/:id/legal-hold",
  requirePermission("document:legal_hold"),
  validate({ params: idParamSchema, body: legalHoldBodySchema }),
  documentController.setLegalHold
);
router.get(
  "/:id/download",
  requirePermission("document:read"),
  validate({ params: idParamSchema }),
  documentController.download
);
router.delete(
  "/:id",
  requirePermission("document:delete"),
  validate({ params: idParamSchema }),
  documentController.remove
);

module.exports = router;
