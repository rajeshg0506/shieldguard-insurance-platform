const { toNumber } = require("../utils/money");
const { getConfigNumber, getConfigValue } = require("./config.service");
const { resolveFreelookWindow } = require("./cancellation.service");

const EXCLUSIONS_BY_TYPE = Object.freeze({
  health: [
    "Cosmetic, dental (non-accidental), and experimental treatments",
    "Self-inflicted injuries and war/nuclear perils",
    "Non-disclosed pre-existing illnesses during the waiting period",
  ],
  life: [
    "Suicide exclusion within the first 12 policy months (standard policy terms apply)",
    "Fraud or material misrepresentation at proposal stage",
  ],
  auto: [
    "Driving without a valid licence or under the influence of intoxicants",
    "Normal wear and tear, mechanical breakdown, and consequential loss",
    "Commercial use under a private vehicle policy",
  ],
  home: [
    "Intentional damage, war, nuclear contamination, and poor maintenance",
    "Unlisted high-value jewellery/cash beyond policy sub-limits",
  ],
  travel: [
    "Pre-existing emergencies excluded under plan terms",
    "Travel against official government advisories or extreme sports without rider",
  ],
});

const WAITING_PERIODS_BY_TYPE = Object.freeze({
  health: [
    "Initial waiting period: 30 days from inception (accidents covered from day 1)",
    "Specified illnesses waiting period: 24 months (configurable demo term)",
    "Pre-existing diseases (PED): up to 36 months (review against current IRDAI Master Circular)",
  ],
  life: ["No routine illness waiting period; contestability subject to statutory terms"],
  auto: ["No waiting period after activation (break-in inspection applies on lapsed revival)"],
  home: ["15 days demo cooling period for non-accidental seepage/damage"],
  travel: ["Covers trips commencing after activation date and verified payment"],
});

async function buildCustomerInformationSheet(policy) {
  const typeKey = String(policy.policyType || "").trim().toLowerCase();
  const isLifeOrHealth = typeKey === "health" || typeKey === "life";
  const graceKey =
    policy.billingCycle === "MONTHLY" ? "policy.grace_days_monthly" : "policy.grace_days_other";
  const [graceDays, freeLookDays, freeLookBasisRaw] = await Promise.all([
    getConfigNumber(graceKey, policy.billingCycle === "MONTHLY" ? 15 : 30),
    getConfigNumber("policy.freelook_days_life_health", 30),
    getConfigValue("policy.freelook_start_basis"),
  ]);
  const freeLookWindow = resolveFreelookWindow(policy, freeLookDays, freeLookBasisRaw);
  const basisLabel =
    freeLookWindow.basis === "START_DATE" ? "policy start date" : "policy issue date";

  const gstRateBps = Number(policy.gstRateBps || 0);
  const gstNote =
    gstRateBps === 0
      ? "Exempt (0% GST — individual life/health since 22 Sep 2025)"
      : "Taxable product under configured GST rate";

  return {
    demoNotice: "DEMO — Not a real insurer. Test policy terms only; verify against current IRDAI rules.",
    generatedAt: new Date().toISOString(),
    policy: {
      id: policy.id,
      policyNumber: policy.policyNumber,
      policyType: policy.policyType,
      planName: policy.plan?.name || "Custom Policy",
      status: policy.status,
      billingCycle: policy.billingCycle,
      startDate: policy.startDate,
      endDate: policy.endDate,
      customerName: policy.customer?.user?.name || "Policyholder",
    },
    cover: {
      currency: "INR",
      sumInsured: toNumber(policy.coverageAmount),
      deductible: toNumber(policy.deductible),
      premiumAmount: toNumber(policy.premiumAmount),
      netPremium: policy.netPremium !== null && policy.netPremium !== undefined ? toNumber(policy.netPremium) : toNumber(policy.premiumAmount),
      gstRateBps,
      gstRatePercent: gstRateBps / 100,
      gstAmount: toNumber(policy.gstAmount || 0),
      gstNote,
    },
    terms: {
      graceDays,
      freeLookDays: isLifeOrHealth ? freeLookDays : 0,
      freeLookStartBasis: isLifeOrHealth ? freeLookWindow.basis : null,
      freeLookAnchorDate: isLifeOrHealth ? freeLookWindow.anchorDate.toISOString().slice(0, 10) : null,
      freeLookEligibleUntil: isLifeOrHealth ? freeLookWindow.eligibleUntil.toISOString().slice(0, 10) : null,
      freeLookNote: isLifeOrHealth
        ? `Eligible for free-look cancellation within ${freeLookDays} days from ${basisLabel} (${freeLookWindow.anchorDate.toISOString().slice(0, 10)}; eligible until ${freeLookWindow.eligibleUntil.toISOString().slice(0, 10)}).`
        : "Standard cancellation terms apply (free-look applies to life and health policies).",
    },
    exclusions: EXCLUSIONS_BY_TYPE[typeKey] || [
      "Fraud, intentional loss, and war/nuclear perils",
      "Events occurring outside the active policy period",
    ],
    waitingPeriods: WAITING_PERIODS_BY_TYPE[typeKey] || [
      "Refer to product schedule for waiting periods",
    ],
    claimSteps: [
      "1. Intimate the claim online via Claims -> Submit Claim with incident date and reason.",
      "2. Upload requested bills, FIR/discharge summary, or diagnostic reports if moved to DOCUMENTS_PENDING.",
      "3. Claims Officer assesses eligibility, checks policy coverage & deductible, and routes dual approval above limit.",
      "4. Finance disburses approved net payout (gross approved minus deductible) with UTR reference.",
      "5. Claim transitions to PAID and then CLOSED with full status history preserved.",
    ],
    nominees: (policy.nominees || []).map((n) => ({
      name: n.name,
      relationship: n.relationship,
      sharePercent: n.sharePercent,
      guardianName: n.guardianName || null,
    })),
  };
}

module.exports = {
  buildCustomerInformationSheet,
};
