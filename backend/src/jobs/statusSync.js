require("dotenv").config();
const { disconnectDatabase } = require("../config/database");
const { syncExpiredPolicies } = require("../services/policy.service");
const { syncOverduePayments } = require("../services/payment.service");
const logger = require("../utils/logger");

async function runStatusSync() {
  await syncExpiredPolicies();
  await syncOverduePayments();
  logger.info("Scheduled status sync completed");
}

if (require.main === module) {
  runStatusSync()
    .catch((err) => {
      logger.error("Scheduled status sync failed", { error: err.message });
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabase();
    });
}

module.exports = { runStatusSync };
