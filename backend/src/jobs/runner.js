require("dotenv").config();
const { Client } = require("pg");
const { disconnectDatabase } = require("../config/database");
const { runStatusSync } = require("./statusSync");
const { runDailyReconciliation } = require("../services/reconciliation.service");
const { purgeSoftDeletedDocuments } = require("../services/document.service");
const { purgeExpiredTempPasswords } = require("../services/admin.service");
const logger = require("../utils/logger");
const { recordJobFailure } = require("../utils/metrics");

// Advisory-locked job runner using a DEDICATED pg.Client session so
// pg_try_advisory_lock and pg_advisory_unlock ALWAYS run on the exact same DB connection.
async function runWithAdvisoryLock(jobName, fn, connectionString = process.env.DATABASE_URL) {
  if (!connectionString || typeof connectionString !== "string") {
    throw new Error("DATABASE_URL connection string is required for advisory-locked jobs");
  }

  const client = new Client({ connectionString });
  await client.connect();
  let locked = false;
  try {
    const res = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [jobName]);
    locked = Boolean(res.rows?.[0]?.locked);
    if (!locked) {
      logger.info("Skipping job — advisory lock held by another instance", { jobName });
      return { ran: false, reason: "LOCK_HELD", jobName };
    }

    const result = await fn();
    return { ran: true, jobName, result };
  } finally {
    if (locked) {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [jobName]).catch((err) => {
        logger.warn("Failed to release advisory lock", { jobName, error: err.message });
      });
    }
    await client.end().catch(() => {});
  }
}

async function runAllScheduledJobs() {
  const statusOut = await runWithAdvisoryLock("shieldguard:status-sync", () => runStatusSync());
  const reconOut = await runWithAdvisoryLock("shieldguard:daily-reconciliation", () =>
    runDailyReconciliation(null, new Date())
  );
  const purgeOut = await runWithAdvisoryLock("shieldguard:document-purge", () =>
    purgeSoftDeletedDocuments(new Date())
  );
  const tempPwPurgeOut = await runWithAdvisoryLock("shieldguard:temp-pw-purge", () =>
    purgeExpiredTempPasswords(new Date())
  );
  logger.info("Scheduled job cycle completed", {
    statusSyncRan: statusOut.ran,
    reconciliationRan: reconOut.ran,
    documentPurgeRan: purgeOut.ran,
    tempPwPurgeRan: tempPwPurgeOut.ran,
  });
  return { statusOut, reconOut, purgeOut, tempPwPurgeOut };
}

async function startSchedulerLoop() {
  const intervalMs = Math.max(60_000, Number(process.env.JOB_INTERVAL_MS || 60 * 60 * 1000));
  let stopping = false;

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    await disconnectDatabase();
    process.exit(0);
  };

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  logger.info("Scheduler loop started", { intervalMs });
  await runAllScheduledJobs().catch((err) => {
    recordJobFailure();
    logger.error("Initial scheduled job cycle failed", { error: err.message });
  });

  const timer = setInterval(() => {
    if (stopping) return;
    runAllScheduledJobs().catch((err) => {
      recordJobFailure();
      logger.error("Scheduled job cycle failed", { error: err.message });
    });
  }, intervalMs);
}

if (require.main === module) {
  if (process.argv.includes("--loop")) {
    startSchedulerLoop();
  } else {
    runAllScheduledJobs()
      .catch((err) => {
        recordJobFailure();
        logger.error("Job runner failed", { error: err.message });
        process.exitCode = 1;
      })
      .finally(async () => {
        await disconnectDatabase();
      });
  }
}

module.exports = {
  runWithAdvisoryLock,
  runAllScheduledJobs,
};
