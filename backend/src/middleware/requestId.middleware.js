const crypto = require("crypto");

function requestIdMiddleware(req, res, next) {
  const incoming = req.headers["x-request-id"];
  const id =
    typeof incoming === "string" && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming)
      ? incoming
      : crypto.randomUUID();
  req.id = id;
  res.setHeader("X-Request-Id", id);
  next();
}

module.exports = {
  requestIdMiddleware,
};
