const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { ALL_ROLES, ROLE_PERMISSIONS } = require("../src/auth/permissions");

// E2: Cross-role two-person separation-of-duties invariants.
// No single role may hold both sides of any of these pairs.
const STRICT_SEGREGATED_PAIRS = [
  ["proposal:create", "proposal:review", "Proposal submitter vs reviewer"],
  ["kyc:submit", "kyc:verify", "KYC submitter vs verifier"],
  ["claim:create", "claim:review", "Claim filer vs approver"],
  ["claim:review", "claim:payout", "Claim approver vs payout officer"],
  ["cancellation:create", "cancellation:review", "Cancellation requester vs reviewer"],
  ["cancellation:review", "cancellation:payout", "Cancellation reviewer vs refund payer"],
  ["endorsement:create", "endorsement:review", "Endorsement requester vs reviewer"],
  ["payment:create", "payment:verify_offline", "Payment initiator vs offline verifier"],
  ["admin:users", "proposal:review", "Admin vs proposal approval"],
  ["admin:users", "claim:review", "Admin vs claim approval"],
  ["admin:users", "claim:payout", "Admin vs claim payout"],
  ["admin:users", "payment:verify_offline", "Admin vs offline payment verification"],
];

// Documented peer-level two-person controls where two DIFFERENT users of the same role are required
// at runtime via assertNotSelfApproval(actor.id, creatorId).
const PEER_MAKER_CHECKER_PAIRS = [
  ["FINANCE", "payment:record_offline", "payment:verify_offline"],
];

function collectRoutes(stack, prefix = "") {
  const routes = [];
  if (!Array.isArray(stack)) return routes;
  for (const layer of stack) {
    if (layer.route) {
      const methods = Object.keys(layer.route.methods || {}).filter((m) => layer.route.methods[m]);
      const handlers = (layer.route.stack || []).map((s) => s.handle);
      const routePath = normalizePath(`${prefix}${layer.route.path}`);
      for (const method of methods) {
        routes.push({
          method: method.toUpperCase(),
          path: routePath,
          handlers,
        });
      }
    } else if (layer.name === "router" && layer.handle?.stack) {
      const mount = extractMountPath(layer);
      routes.push(...collectRoutes(layer.handle.stack, `${prefix}${mount}`));
    }
  }
  return routes;
}

function extractMountPath(layer) {
  if (layer.path) return layer.path;
  if (layer.regexp && layer.regexp.source) {
    const src = layer.regexp.source;
    const match = src.match(/^\^\\\/([^\\?]+?)(?:\\\/\?\(\?=\\\/\|\$\)|\\\/\?\$|\$)/);
    if (match) return `/${match[1].replace(/\\\//g, "/")}`;
    // Express 5 path-to-regexp mount format fallback
    const simple = src.match(/^\^((?:\\\/[a-zA-Z0-9_-]+)+)/);
    if (simple) return simple[1].replace(/\\\//g, "/");
  }
  return "";
}

function normalizePath(p) {
  const cleaned = p.replace(/\/+/g, "/");
  if (cleaned.length > 1 && cleaned.endsWith("/")) return cleaned.slice(0, -1);
  return cleaned || "/";
}

function hasRequirePermission(handlers) {
  return handlers.some((fn) => {
    if (typeof fn !== "function") return false;
    const src = Function.prototype.toString.call(fn);
    return src.includes("does not have permission") && src.includes("hasPermission");
  });
}

// Explicit allowlist of routes that intentionally do NOT use requirePermission.
const PUBLIC_ALLOWLIST = new Set([
  "GET /api/health",
  "GET /api/health/live",
  "GET /api/health/ready",
  "GET /api/metrics", // protected by authorizeMetrics (METRICS_TOKEN or audit:read)
  "POST /api/webhooks/razorpay", // HMAC webhook signature verification
  "GET /api/public/products",
  "GET /api/public/products/:id",
  "POST /api/public/quote",
  "GET /api/public/sitemap.xml",
  "GET /api/public/content",
  "POST /api/auth/register",
  "POST /api/auth/login",
  "POST /api/auth/refresh",
  "POST /api/auth/logout",
  "POST /api/auth/logout-all", // authenticated session-self
  "POST /api/auth/mfa/verify",
  "POST /api/auth/mfa/enroll/start", // restricted MFA_ENROLL_ONLY allowed
  "POST /api/auth/mfa/enroll/confirm", // restricted MFA_ENROLL_ONLY allowed
  "POST /api/auth/mfa/recovery-codes", // authenticated session-self
  "GET /api/auth/mfa/status", // authenticated session-self
  "GET /api/auth/sessions", // authenticated session-self
  "DELETE /api/auth/sessions/:id", // authenticated session-self
  "POST /api/auth/verify-email",
  "POST /api/auth/verify-email/request",
  "POST /api/auth/verify-email/confirm",
  "POST /api/auth/resend-verification",
  "POST /api/auth/forgot-password",
  "POST /api/auth/reset-password",
  "POST /api/auth/accept-invitation",
  "POST /api/auth/accept-invitation/mfa-start",
  "GET /api/auth/me", // authenticated session-self
  "PATCH /api/auth/me", // authenticated session-self
  "POST /api/auth/mfa/recovery-codes/regenerate", // authenticated session-self
  "POST /api/auth/change-password", // authenticated session-self
  "GET /api/plans",
  "GET /api/plans/:id",
  "POST /api/plans/quote",
  "GET /api/public/seo-config",
  "GET /api/public/plans",
  "GET /api/public/add-ons",
  "GET /api/public/privacy-notice",
  "GET /api/privacy/notice", // public privacy notice
]);

describe("Stage E: Access Control Matrix (E2) & Router Permission Guard Scan (E3)", () => {
  it("E2: prints role-by-permission matrix and blocks any single role from holding both sides of a segregated two-person control", () => {
    const allPerms = new Set();
    for (const role of ALL_ROLES) {
      for (const perm of ROLE_PERMISSIONS[role]) {
        allPerms.add(perm);
      }
    }

    const sortedPerms = [...allPerms].sort();
    const violations = [];
    for (const [left, right, label] of STRICT_SEGREGATED_PAIRS) {
      for (const role of ALL_ROLES) {
        if (ROLE_PERMISSIONS[role].has(left) && ROLE_PERMISSIONS[role].has(right)) {
          violations.push(`${role} holds both '${left}' and '${right}' (${label})`);
        }
      }
    }

    // Print summary table for audit visibility
    const header = ["PERMISSION".padEnd(28), ...ALL_ROLES.map((r) => r.slice(0, 6).padEnd(7))].join(" ");
    console.log("\n=== E2 Role x Permission Matrix ===");
    console.log(header);
    for (const perm of sortedPerms) {
      const row = [
        perm.padEnd(28),
        ...ALL_ROLES.map((r) => (ROLE_PERMISSIONS[r].has(perm) ? "YES" : ".").padEnd(7)),
      ].join(" ");
      console.log(row);
    }
    console.log("Peer maker-checker (same role, different userId enforced at runtime):");
    for (const [role, a, b] of PEER_MAKER_CHECKER_PAIRS) {
      console.log(`  - ${role}: ${a} + ${b} (assertNotSelfApproval)`);
    }

    assert.deepEqual(violations, [], `Separation-of-duties violation(s):\n${violations.join("\n")}`);
  });

  it("E3: every API route outside the explicit public allowlist uses requirePermission", () => {
    const MOUNTS = [
      ["/api", require("../src/routes/index")],
      ["/api/auth", require("../src/routes/auth.routes")],
      ["/api/customers", require("../src/routes/customer.routes")],
      ["/api/plans", require("../src/routes/plan.routes")],
      ["/api/policies", require("../src/routes/policy.routes")],
      ["/api/claims", require("../src/routes/claim.routes")],
      ["/api/payments", require("../src/routes/payment.routes")],
      ["/api/documents", require("../src/routes/document.routes")],
      ["/api/dashboard", require("../src/routes/dashboard.routes")],
      ["/api/notifications", require("../src/routes/notification.routes")],
      ["/api/audit-logs", require("../src/routes/audit.routes")],
      ["/api/admin", require("../src/routes/admin.routes")],
      ["/api/quotes", require("../src/routes/quote.routes")],
      ["/api/kyc", require("../src/routes/kyc.routes")],
      ["/api/proposals", require("../src/routes/proposal.routes")],
      ["/api/commissions", require("../src/routes/commission.routes")],
      ["/api/reconciliation", require("../src/routes/reconciliation.routes")],
      ["/api/cancellations", require("../src/routes/cancellation.routes")],
      ["/api/endorsements", require("../src/routes/endorsement.routes")],
      ["/api/grievances", require("../src/routes/grievance.routes")],
      ["/api/privacy", require("../src/routes/privacy.routes")],
      ["/api/public", require("../src/routes/public.routes")],
    ];

    const routes = [];
    for (const [mountPrefix, rtr] of MOUNTS) {
      const stack = rtr?.stack || [];
      const routerLevelHandlers = stack.filter((l) => !l.route).map((l) => l.handle);
      const routerProtected = hasRequirePermission(routerLevelHandlers);
      for (const layer of stack) {
        if (!layer.route) continue;
        const methods = Object.keys(layer.route.methods || {}).filter((m) => layer.route.methods[m]);
        const handlers = (layer.route.stack || []).map((s) => s.handle);
        const routePath = normalizePath(`${mountPrefix}${layer.route.path}`);
        for (const method of methods) {
          routes.push({
            method: method.toUpperCase(),
            path: routePath,
            handlers,
            protectedByRouter: routerProtected,
          });
        }
      }
    }

    assert.ok(routes.length >= 80, `Expected >= 80 API routes discovered, got ${routes.length}`);

    const unprotected = [];
    for (const r of routes) {
      const key = `${r.method} ${r.path}`;
      if (PUBLIC_ALLOWLIST.has(key)) continue;
      if (!r.protectedByRouter && !hasRequirePermission(r.handlers)) {
        unprotected.push(key);
      }
    }

    assert.deepEqual(
      unprotected,
      [],
      `Unprotected API route(s) missing requirePermission:\n${unprotected.join("\n")}`
    );
  });
});
