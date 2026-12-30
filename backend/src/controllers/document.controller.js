const documentService = require("../services/document.service");

const list = async (req, res) => {
  const data = await documentService.listDocuments(req.user, req.validated.query);
  res.json({ success: true, data });
};

const upload = async (req, res) => {
  const data = await documentService.uploadDocument(req.user, req.file, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Document uploaded successfully",
    data,
  });
};

const download = async (req, res) => {
  const { doc, absolutePath } = await documentService.getDocumentForDownload(
    req.user,
    req.validated.params.id
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.download(absolutePath, doc.fileName);
};

const remove = async (req, res) => {
  const data = await documentService.deleteDocument(
    req.user,
    req.validated.params.id,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Document deleted successfully",
    data,
  });
};

const listDeleted = async (req, res) => {
  const data = await documentService.listDeletedDocuments(req.user, req.validated.query, {
    ipAddress: req.ip,
  });
  res.json({ success: true, data });
};

const downloadDeleted = async (req, res) => {
  const { doc, absolutePath } = await documentService.getDeletedDocumentForDownload(
    req.user,
    req.validated.params.id,
    { ipAddress: req.ip }
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.download(absolutePath, doc.fileName);
};

const setLegalHold = async (req, res) => {
  const data = await documentService.setDocumentLegalHold(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Legal hold updated",
    data,
  });
};

module.exports = {
  list,
  upload,
  download,
  remove,
  listDeleted,
  downloadDeleted,
  setLegalHold,
};
