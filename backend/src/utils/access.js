const { ForbiddenError } = require("./errors");

const ALLOWED_CLAIM_TRANSITIONS = {
  // Legacy statuses kept valid for existing rows
  PENDING: new Set(["UNDER_REVIEW", "DOCUMENTS_PENDING", "ASSESSMENT", "SECOND_APPROVAL_REQUIRED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED"]),
  UNDER_REVIEW: new Set(["DOCUMENTS_PENDING", "ASSESSMENT", "SECOND_APPROVAL_REQUIRED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED"]),
  // Phase 4C-1 full lifecycle (fast-track from INTIMATED allowed for simple claims)
  INTIMATED: new Set(["DOCUMENTS_PENDING", "ASSESSMENT", "SECOND_APPROVAL_REQUIRED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED"]),
  DOCUMENTS_PENDING: new Set(["ASSESSMENT", "REJECTED"]),
  ASSESSMENT: new Set(["DOCUMENTS_PENDING", "SECOND_APPROVAL_REQUIRED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED"]),
  SECOND_APPROVAL_REQUIRED: new Set(["APPROVED", "PARTIALLY_APPROVED", "REJECTED"]),
  APPROVED: new Set(["PAYOUT_PENDING", "PAID"]),
  PARTIALLY_APPROVED: new Set(["PAYOUT_PENDING", "PAID"]),
  PAYOUT_PENDING: new Set(["PAID"]),
  PAID: new Set(["CLOSED"]),
  CLOSED: new Set([]),
  REJECTED: new Set([]),
};

const ALLOWED_POLICY_TRANSITIONS = {
  PENDING_PAYMENT: new Set(["ACTIVE", "LAPSED", "CANCELLED"]),
  ACTIVE: new Set(["LAPSED", "EXPIRED", "CANCELLED"]),
  LAPSED: new Set(["PENDING_PAYMENT", "CANCELLED"]),
  EXPIRED: new Set([]),
  CANCELLED: new Set([]),
};

const ALLOWED_PROPOSAL_TRANSITIONS = {
  PENDING: new Set(["INFO_REQUESTED", "APPROVED", "REJECTED"]),
  INFO_REQUESTED: new Set(["APPROVED", "REJECTED"]),
  APPROVED: new Set([]),
  REJECTED: new Set([]),
};

const READ_ALL_ROLES = new Set(["ADMIN", "UNDERWRITER", "CLAIMS_OFFICER", "FINANCE"]);

function canTransitionClaim(fromStatus, toStatus) {
  if (fromStatus === toStatus) return false;
  return ALLOWED_CLAIM_TRANSITIONS[fromStatus]?.has(toStatus) ?? false;
}

function canTransitionPolicy(fromStatus, toStatus) {
  if (fromStatus === toStatus) return false;
  return ALLOWED_POLICY_TRANSITIONS[fromStatus]?.has(toStatus) ?? false;
}

function canTransitionProposal(fromStatus, toStatus) {
  if (fromStatus === toStatus) return false;
  return ALLOWED_PROPOSAL_TRANSITIONS[fromStatus]?.has(toStatus) ?? false;
}

function isStaff(user) {
  return Boolean(user && user.role !== "CUSTOMER");
}

function isAdmin(user) {
  return user?.role === "ADMIN";
}

function assertCustomerAccess(user, customer) {
  if (!user) throw new ForbiddenError("Authentication required");
  if (READ_ALL_ROLES.has(user.role)) return;
  if (user.role === "AGENT") {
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
  ALLOWED_PROPOSAL_TRANSITIONS,
  READ_ALL_ROLES,
  canTransitionClaim,
  canTransitionPolicy,
  canTransitionProposal,
  isStaff,
  isAdmin,
  assertCustomerAccess,
};
