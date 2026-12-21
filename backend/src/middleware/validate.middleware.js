const { ValidationError } = require("../utils/errors");

function formatZodIssues(error) {
  const issues = error?.issues || error?.errors || [];
  return issues.map((issue) => ({
    field: issue.path.join(".") || "input",
    message: issue.message,
  }));
}

function validate(schemas = {}) {
  return (req, _res, next) => {
    const validated = req.validated || {};

    for (const part of ["params", "query", "body"]) {
      const schema = schemas[part];
      if (!schema) continue;

      const parsed = schema.safeParse(req[part] ?? {});
      if (!parsed.success) {
        return next(
          new ValidationError(
            `Invalid request ${part}`,
            formatZodIssues(parsed.error)
          )
        );
      }

      validated[part] = parsed.data;
      if (part === "body") {
        req.body = parsed.data;
      }
    }

    req.validated = validated;
    next();
  };
}

module.exports = {
  validate,
  formatZodIssues,
};
