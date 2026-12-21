const { ForbiddenError, UnauthorizedError } = require("../utils/errors");

function authorize(...allowedRoles) {
  const roleSet = new Set(allowedRoles);

  return (req, _res, next) => {
    if (!req.user) {
      return next(new UnauthorizedError("Authentication required"));
    }

    if (roleSet.size > 0 && !roleSet.has(req.user.role)) {
      return next(
        new ForbiddenError(
          `Role '${req.user.role}' is not allowed to perform this action`
        )
      );
    }

    next();
  };
}

module.exports = {
  authorize,
};
