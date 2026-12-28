async function lockPolicyRow(tx, policyId) {
  if (!tx || typeof tx.$queryRaw !== "function") {
    if (process.env.NODE_ENV === "test") {
      return;
    }
    throw new Error("Database row locking ($queryRaw) is required for transactional integrity");
  }
  await tx.$queryRaw`SELECT id FROM "Policy" WHERE id = ${policyId} FOR UPDATE`;
}

module.exports = {
  lockPolicyRow,
};
