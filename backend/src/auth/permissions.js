const { ForbiddenError, UnauthorizedError } = require("../utils/errors");

const STAFF_ROLES = Object.freeze([
  "ADMIN",
  "AGENT",
  "UNDERWRITER",
  "CLAIMS_OFFICER",
  "FINANCE",
]);

const ALL_ROLES = Object.freeze([...STAFF_ROLES, "CUSTOMER"]);

// Central default-deny permission matrix: role -> Set of allowed action keys.
// ADMIN is intentionally excluded from day-to-day underwriting, claim, and payment approvals.
const ROLE_PERMISSIONS = Object.freeze({
  CUSTOMER: new Set([
    "auth:self",
    "plan:read",
    "plan:quote",
    "quote:create",
    "quote:read",
    "customer:read",
    "customer:update",
    "kyc:read",
    "kyc:submit",
    "proposal:create",
    "proposal:read",
    "policy:read",
    "policy:nominees",
    "cancellation:create",
    "cancellation:read",
    "endorsement:create",
    "endorsement:read",
    "grievance:create",
    "grievance:read",
    "grievance:reply",
    "grievance:escalate",
    "privacy:self",
    "claim:create",
    "claim:read",
    "payment:create",
    "payment:read",
    "document:upload",
    "document:read",
    "document:delete",
    "notification:self",
    "dashboard:read",
    "dashboard:customer",
  ]),
  AGENT: new Set([
    "auth:self",
    "plan:read",
    "plan:quote",
    "quote:create",
    "quote:read",
    "customer:read",
    "customer:create",
    "customer:update",
    "customer:export",
    "customer:list_agents",
    "kyc:read",
    "kyc:submit",
    "proposal:create",
    "proposal:read",
    "policy:read",
    "policy:nominees",
    "policy:export",
    "cancellation:create",
    "cancellation:read",
    "endorsement:create",
    "endorsement:read",
    "grievance:create",
    "grievance:read",
    "grievance:reply",
    "grievance:escalate",
    "privacy:self",
    "claim:create",
    "claim:read",
    "claim:export",
    "payment:create",
    "payment:read",
    "payment:export",
    "document:upload",
    "document:read",
    "document:delete",
    "commission:read",
    "notification:self",
    "dashboard:read",
    "dashboard:agent",
  ]),
  UNDERWRITER: new Set([
    "auth:self",
    "plan:read",
    "plan:quote",
    "quote:read",
    "customer:read",
    "kyc:read",
    "kyc:verify",
    "proposal:read",
    "proposal:review",
    "policy:read",
    "policy:nominees",
    "policy:export",
    "policy:create",
    "policy:update",
    "policy:renew",
    "policy:revive",
    "policy:cancel",
    "cancellation:read",
    "cancellation:review",
    "endorsement:read",
    "endorsement:review",
    "grievance:read",
    "grievance:reply",
    "grievance:manage",
    "grievance:escalate",
    "privacy:self",
    "document:read",
    "notification:self",
    "dashboard:read",
    "dashboard:underwriter",
  ]),
  CLAIMS_OFFICER: new Set([
    "auth:self",
    "plan:read",
    "customer:read",
    "policy:read",
    "claim:read",
    "claim:export",
    "claim:review",
    "claim:close",
    "grievance:read",
    "grievance:reply",
    "grievance:manage",
    "grievance:escalate",
    "privacy:self",
    "document:read",
    "notification:self",
    "dashboard:read",
    "dashboard:claims_officer",
  ]),
  FINANCE: new Set([
    "auth:self",
    "plan:read",
    "customer:read",
    "policy:read",
    "claim:read",
    "claim:payout",
    "claim:close",
    "cancellation:read",
    "cancellation:payout",
    "grievance:read",
    "grievance:reply",
    "grievance:manage",
    "grievance:escalate",
    "privacy:self",
    "payment:read",
    "payment:export",
    "payment:record_offline",
    "payment:verify_offline",
    "payment:refund",
    "payment:reconcile",
    "reconciliation:read",
    "reconciliation:run",
    "commission:read",
    "document:read",
    "document:upload",
    "notification:self",
    "dashboard:read",
    "dashboard:finance",
  ]),
  ADMIN: new Set([
    "auth:self",
    "plan:read",
    "plan:quote",
    "plan:manage",
    "quote:read",
    "customer:read",
    "customer:create",
    "customer:update",
    "customer:export",
    "customer:list_agents",
    "customer:unassigned",
    "customer:assign_agent",
    "customer:deactivate",
    "kyc:read",
    "proposal:read",
    "policy:read",
    "policy:export",
    "cancellation:read",
    "endorsement:read",
    "grievance:read",
    "grievance:reply",
    "grievance:manage",
    "grievance:escalate",
    "privacy:self",
    "privacy:admin",
    "claim:read",
    "claim:export",
    "payment:read",
    "payment:export",
    "document:read",
    "commission:read",
    "admin:users",
    "admin:unlock",
    "admin:invitations",
    "admin:config",
    "document:read_deleted",
    "document:legal_hold",
    "audit:read",
    "notification:self",
    "dashboard:read",
    "dashboard:admin",
  ]),
});

function hasPermission(role, action) {
  if (!role || !action) return false;
  const set = ROLE_PERMISSIONS[role];
  if (!set) return false;
  return set.has(action);
}

// Default-deny Express middleware enforcing the central permission matrix.
function requirePermission(action) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new UnauthorizedError("Authentication required"));
    }
    if (!hasPermission(req.user.role, action)) {
      return next(
        new ForbiddenError(
          `Role '${req.user.role}' does not have permission '${action}'`
        )
      );
    }
    next();
  };
}

// Maker-checker guard: nobody (including ADMIN) may approve a record they created.
function assertNotSelfApproval(actorId, creatorId, label = "this request") {
  if (creatorId !== null && creatorId !== undefined && Number(actorId) === Number(creatorId)) {
    throw new ForbiddenError(
      `Self-approval is not allowed: you cannot approve ${label} that you created`,
      "SELF_APPROVAL_BLOCKED"
    );
  }
}

module.exports = {
  STAFF_ROLES,
  ALL_ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  requirePermission,
  assertNotSelfApproval,
};
