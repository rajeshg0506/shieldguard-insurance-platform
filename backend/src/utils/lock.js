function assertRowLockAvailable(tx) {
  if (!tx || typeof tx.$queryRaw !== "function") {
    if (process.env.NODE_ENV === "test") {
      return false;
    }
    throw new Error("Database row locking ($queryRaw) is required for transactional integrity");
  }
  return true;
}

async function lockPolicyRow(tx, policyId) {
  if (!assertRowLockAvailable(tx)) return;
  await tx.$queryRaw`SELECT id FROM "Policy" WHERE id = ${policyId} FOR UPDATE`;
}

async function lockProposalRow(tx, proposalId) {
  if (!assertRowLockAvailable(tx)) return;
  await tx.$queryRaw`SELECT id FROM "Proposal" WHERE id = ${proposalId} FOR UPDATE`;
}

async function lockScheduleRow(tx, scheduleId) {
  if (!assertRowLockAvailable(tx)) return;
  await tx.$queryRaw`SELECT id FROM "PremiumSchedule" WHERE id = ${scheduleId} FOR UPDATE`;
}

async function lockPaymentAttemptRow(tx, attemptId) {
  if (!assertRowLockAvailable(tx)) return;
  await tx.$queryRaw`SELECT id FROM "PaymentAttempt" WHERE id = ${attemptId} FOR UPDATE`;
}

module.exports = {
  assertRowLockAvailable,
  lockPolicyRow,
  lockProposalRow,
  lockScheduleRow,
  lockPaymentAttemptRow,
};
