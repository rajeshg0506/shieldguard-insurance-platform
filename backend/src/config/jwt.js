const { getEnv } = require("./env");

module.exports = {
  get secret() {
    return getEnv().JWT_SECRET;
  },
  get expiresIn() {
    return getEnv().JWT_EXPIRES_IN;
  },
};
