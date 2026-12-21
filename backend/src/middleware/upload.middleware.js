const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { getEnv } = require("../config/env");
const { BadRequestError } = require("../utils/errors");
const { generateStoredFileName } = require("../utils/generators");

const UPLOAD_DIR = path.resolve(__dirname, "..", "uploads");

const ALLOWED_MIME_EXTENSIONS = {
  "application/pdf": [".pdf"],
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/webp": [".webp"],
  "application/msword": [".doc"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
};

function ensureUploadDir() {
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  }
}

function resolveSafeUploadPath(storedName) {
  const baseName = path.basename(String(storedName || ""));
  if (!baseName || baseName !== storedName) {
    throw new BadRequestError("Invalid document filename");
  }
  const resolved = path.resolve(UPLOAD_DIR, baseName);
  const relative = path.relative(UPLOAD_DIR, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new BadRequestError("Invalid document path");
  }
  return resolved;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    try {
      ensureUploadDir();
      cb(null, UPLOAD_DIR);
    } catch (err) {
      cb(err);
    }
  },
  filename: (_req, file, cb) => {
    cb(null, generateStoredFileName(file.originalname));
  },
});

function fileFilter(_req, file, cb) {
  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const allowedExts = ALLOWED_MIME_EXTENSIONS[file.mimetype];

  if (!allowedExts || !allowedExts.includes(ext)) {
    return cb(
      new BadRequestError(
        "Unsupported file type. Allowed formats: PDF, PNG, JPG, JPEG, WEBP, DOC, DOCX"
      )
    );
  }
  cb(null, true);
}

function createUploadMiddleware() {
  const maxBytes = (() => {
    try {
      return getEnv().maxUploadBytes;
    } catch {
      return 5 * 1024 * 1024;
    }
  })();

  return multer({
    storage,
    fileFilter,
    limits: {
      fileSize: maxBytes,
      files: 1,
    },
  });
}

const uploadSingleDocument = (req, res, next) => {
  const uploader = createUploadMiddleware().single("file");
  uploader(req, res, next);
};

module.exports = {
  UPLOAD_DIR,
  ALLOWED_MIME_EXTENSIONS,
  ensureUploadDir,
  resolveSafeUploadPath,
  uploadSingleDocument,
};
