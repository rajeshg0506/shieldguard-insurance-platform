const multer = require("multer");
const { ZodError } = require("zod");
const { AppError, NotFoundError } = require("../utils/errors");
const { formatZodIssues } = require("./validate.middleware");
const logger = require("../utils/logger");

function notFoundHandler(req, _res, next) {
  next(new NotFoundError(`Route ${req.method} ${req.originalUrl} not found`));
}

function mapPrismaError(err) {
  switch (err.code) {
    case "P2002": {
      const target = Array.isArray(err.meta?.target)
        ? err.meta.target.join(", ")
        : err.meta?.target || "unique field";
      return {
        statusCode: 409,
        code: "CONFLICT",
        message: `A record with this ${target} already exists`,
      };
    }
    case "P2025":
      return {
        statusCode: 404,
        code: "NOT_FOUND",
        message: "Requested record was not found",
      };
    case "P2003":
      return {
        statusCode: 400,
        code: "INVALID_REFERENCE",
        message: "Referenced record does not exist or cannot be modified due to existing links",
      };
    case "P2000":
    case "P2006":
    case "P2023":
      return {
        statusCode: 400,
        code: "INVALID_INPUT",
        message: "One or more input values are invalid",
      };
    default:
      return null;
  }
}

function errorHandler(err, req, res, _next) {
  const isProd = process.env.NODE_ENV === "production";
  const requestId = req.id || null;

  let statusCode = 500;
  let code = "INTERNAL_ERROR";
  let message = "An unexpected error occurred";
  let details = null;

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    code = err.code;
    message = err.message;
    details = err.details || null;
  } else if (err instanceof ZodError || err?.name === "ZodError") {
    statusCode = 400;
    code = "VALIDATION_ERROR";
    message = "Validation failed";
    details = formatZodIssues(err);
  } else if (err instanceof multer.MulterError) {
    statusCode = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    code = err.code;
    message =
      err.code === "LIMIT_FILE_SIZE"
        ? "Uploaded file exceeds the maximum allowed size"
        : err.message;
  } else if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    statusCode = 400;
    code = "INVALID_JSON";
    message = "Malformed JSON request body";
  } else if (
    err?.meta?.driverAdapterError?.cause?.code === "23001" ||
    err?.message?.includes("violates RESTRICT setting")
  ) {
    statusCode = 409;
    code = "RESTRICT_VIOLATION";
    message = "Record cannot be deleted because linked records must be retained";
  } else if (err?.code && typeof err.code === "string" && err.code.startsWith("P2")) {
    const mapped = mapPrismaError(err);
    if (mapped) {
      statusCode = mapped.statusCode;
      code = mapped.code;
      message = mapped.message;
    }
  } else if (err?.name === "JsonWebTokenError" || err?.name === "TokenExpiredError") {
    statusCode = 401;
    code = err.name === "TokenExpiredError" ? "TOKEN_EXPIRED" : "INVALID_TOKEN";
    message =
      err.name === "TokenExpiredError"
        ? "Authentication token has expired"
        : "Invalid authentication token";
  } else if (err?.statusCode && Number.isInteger(err.statusCode)) {
    statusCode = err.statusCode;
    message = err.message || message;
  }

  if (statusCode >= 500) {
    logger.error("Unhandled server error", {
      requestId,
      method: req.method,
      path: req.originalUrl,
      errorName: err?.name,
      errorCode: err?.code,
      errorMessage: err?.message,
      stack: isProd ? undefined : err?.stack,
    });
  }

  const payload = {
    success: false,
    code,
    message,
    requestId,
  };

  if (details) {
    payload.details = details;
  }

  if (!isProd && statusCode >= 500 && err?.message) {
    payload.debug = err.message;
  }

  res.status(statusCode).json(payload);
}

module.exports = {
  notFoundHandler,
  errorHandler,
  mapPrismaError,
};
