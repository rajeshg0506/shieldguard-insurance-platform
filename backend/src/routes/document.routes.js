const express = require("express");
const documentController = require("../controllers/document.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { validate } = require("../middleware/validate.middleware");
const { uploadSingleDocument } = require("../middleware/upload.middleware");
const { idParamSchema } = require("../validators/common.validator");
const {
  listDocumentsQuerySchema,
  uploadDocumentBodySchema,
} = require("../validators/document.validator");

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  validate({ query: listDocumentsQuerySchema }),
  documentController.list
);
router.post(
  "/",
  uploadSingleDocument,
  validate({ body: uploadDocumentBodySchema }),
  documentController.upload
);
router.get(
  "/:id/download",
  validate({ params: idParamSchema }),
  documentController.download
);
router.delete(
  "/:id",
  validate({ params: idParamSchema }),
  documentController.remove
);

module.exports = router;
