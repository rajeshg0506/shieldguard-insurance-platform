const { ForbiddenError } = require("./errors");

const ALLOWED_CLAIM_TRANSITIONS = {
  PENDING: new Set(["UNDER_REVIEW", "APPROVED", "REJECTED"]),
  UNDER_REVIEW: new Set(["APPROVED", "REJECTED"]),
  APPROVED: new Set([]),
  REJECTED: new Set([]),
};

const ALLOWED_POLICY_TRANSITIONS = {
  ACTIVE: new Set(["EXPIRED", "CANCELLED"]),
  EXPIRED: new Set([]),
  CANCELLED: new Set([]),
};

function canTransitionClaim(fromStatus, toStatus) {
  if (fromStatus === toStatus) return false;
  return ALLOWED_CLAIM_TRANSITIONS[fromStatus]?.has(toStatus) ?? false;
}

function canTransitionPolicy(fromStatus, toStatus) {
  if (fromStatus === toStatus) return false;
  return ALLOWED_POLICY_TRANSITIONS[fromStatus]?.has(toStatus) ?? false;
}

function isStaff(user) {
  return user?.role === "ADMIN" || user?.role === "AGENT";
}

function isAdmin(user) {
  return user?.role === "ADMIN";
}

function assertCustomerAccess(user, customer) {
  if (!user) throw new ForbiddenError("Authentication required");
  if (user.role === "ADMIN") return;
  if (user.role === "AGENT") {
    // Agents can only access customers explicitly assigned to them.
    if (customer && customer.agentId !== null && customer.agentId === user.id) {
      return;
    }
    throw new ForbiddenError("You can only access customers assigned to you");
  }
  if (user.role === "CUSTOMER" && customer && customer.userId === user.id) {
    return;
  }
  throw new ForbiddenError("You do not have access to this customer record");
}

module.exports = {
  ALLOWED_CLAIM_TRANSITIONS,
  ALLOWED_POLICY_TRANSITIONS,
  canTransitionClaim,
  canTransitionPolicy,
  isStaff,
  isAdmin,
  assertCustomerAccess,
};
