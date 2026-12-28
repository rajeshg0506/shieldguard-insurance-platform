const express = require("express");
const planService = require("../services/plan.service");
const pricingService = require("../services/pricing.service");
const privacyService = require("../services/privacy.service");
const { validate } = require("../middleware/validate.middleware");
const { quoteRequestSchema } = require("../validators/plan.validator");
const { createApiLimiter } = require("../middleware/rateLimit.middleware");

const router = express.Router();

const PUBLIC_PATHS = [
  "/",
  "/products",
  "/quote",
  "/claim-help",
  "/faq",
  "/contact",
  "/privacy",
  "/terms",
  "/login",
];

function buildSitemapXml(baseUrl) {
  const cleanBase = String(baseUrl || "http://localhost:5173").replace(/\/+$/, "");
  const today = new Date().toISOString().slice(0, 10);
  const urls = PUBLIC_PATHS.map(
    (p) => `  <url>
    <loc>${cleanBase}${p}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${p === "/" || p === "/products" ? "weekly" : "monthly"}</changefreq>
  </url>`
  ).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

router.use(createApiLimiter());

router.get("/plans", async (_req, res) => {
  const plans = await planService.listPlans({}, null);
  const enriched = await Promise.all(
    plans.map(async (plan) => {
      const gst = await pricingService.getGstRateBpsForPlan(plan).catch(() => ({ gstRateBps: 0 }));
      return {
        id: plan.id,
        code: plan.code,
        name: plan.name,
        policyType: plan.policyType,
        description: plan.description,
        baseAnnualRate: plan.baseAnnualRate,
        minCoverage: plan.minCoverage,
        maxCoverage: plan.maxCoverage,
        defaultDeductible: plan.defaultDeductible,
        durationMonths: plan.durationMonths,
        features: plan.features,
        gstRatePercent: gst.gstRateBps / 100,
        gstExempt: gst.gstRateBps === 0,
      };
    })
  );
  res.json({
    success: true,
    demoDisclaimer: "DEMO — not a real insurer, test payments only",
    data: enriched,
  });
});

router.get("/add-ons", async (req, res) => {
  const data = await pricingService.listAddOns(req.query.policyType || undefined);
  res.json({ success: true, data });
});

router.post("/quote", validate({ body: quoteRequestSchema }), async (req, res) => {
  // Public estimator never saves to DB and never accepts client prices.
  const data = await planService.calculateQuote(req.body);
  res.json({
    success: true,
    demoDisclaimer: "DEMO — not a real insurer, test payments only",
    data,
  });
});

router.get("/privacy-notice", async (_req, res) => {
  const data = await privacyService.getPrivacyNotice();
  res.json({ success: true, data });
});

router.get("/sitemap.xml", (req, res) => {
  const proto = req.protocol || "http";
  const host = req.get("host") || "localhost:5173";
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.send(buildSitemapXml(`${proto}://${host}`));
});

module.exports = router;
module.exports.PUBLIC_PATHS = PUBLIC_PATHS;
module.exports.buildSitemapXml = buildSitemapXml;
