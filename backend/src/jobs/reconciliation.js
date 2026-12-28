require("dotenv").config();
const { disconnectDatabase } = require("../config/database");
const { runDailyReconciliation } = require("../services/reconciliation.service");
const logger = require("../utils/logger");

async function main() {
  const run = await runDailyReconciliation(null, new Date());
  logger.info("Daily reconciliation job completed", {
    runId: run.id,
    checkedCount: run.checkedCount,
    mismatchCount: run.mismatchCount,
    status: run.status,
  });
  return run;
}

if (require.main === module) {
  main()
    .catch((err) => {
      logger.error("Daily reconciliation job failed", { error: err.message });
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabase();
    });
}

module.exports = { main };
