const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const morgan = require("morgan");

const { getEnv } = require("./config/env");
const routes = require("./routes");
const { requestIdMiddleware } = require("./middleware/requestId.middleware");
const { createApiLimiter, createWebhookLimiter } = require("./middleware/rateLimit.middleware");
const { notFoundHandler, errorHandler } = require("./middleware/error.middleware");
const webhookController = require("./controllers/webhook.controller");
const { buildSitemapXml } = require("./routes/public.routes");

function preValidateRazorpayWebhook(req, res, next) {
  const sig = req.get("x-razorpay-signature") || "";
  const eventId = req.get("x-razorpay-event-id") || "";
  if (!sig || !/^[a-f0-9]{64}$/i.test(sig.trim())) {
    return res.status(401).json({
      success: false,
      code: "INVALID_WEBHOOK_SIGNATURE",
      message: "Missing or malformed X-Razorpay-Signature header",
    });
  }
  if (!eventId || eventId.length > 160) {
    return res.status(400).json({
      success: false,
      code: "MISSING_EVENT_ID",
      message: "Missing or invalid X-Razorpay-Event-Id header",
    });
  }
  next();
}

function createApp() {
  const app = express();

  let corsOrigins = ["http://localhost:5173"];
  let trustProxy = 0;
  try {
    const env = getEnv();
    corsOrigins = env.corsOrigins;
    trustProxy = env.TRUST_PROXY;
  } catch {
    // Allow app module import in unit tests before env is set; route calls still validate env.
  }

  if (trustProxy > 0) {
    app.set("trust proxy", trustProxy);
  }

  app.disable("x-powered-by");
  app.use(requestIdMiddleware);
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (corsOrigins.includes("*") || corsOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
      exposedHeaders: ["Content-Disposition", "X-Request-Id"],
    })
  );

  if (process.env.NODE_ENV !== "test") {
    app.use(morgan(":method :url :status :res[content-length] - :response-time ms"));
  }

  // Mount Razorpay webhook strictly BEFORE express.json() so HMAC verifies the untouched raw body.
  // Dedicated rate limit + fast header rejection run before parsing the body.
  app.post(
    "/api/webhooks/razorpay",
    createWebhookLimiter(),
    preValidateRazorpayWebhook,
    express.raw({ type: "application/json", limit: "256kb" }),
    webhookController.handleRazorpayWebhook
  );

  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));

  app.get("/", (_req, res) => {
    res.json({
      success: true,
      service: "Insurance Management Platform API",
      version: "2.0.0",
      docs: "/api/health",
    });
  });

  app.get("/sitemap.xml", (req, res) => {
    const base = `${req.protocol || "http"}://${req.get("host") || "localhost:5173"}`;
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.send(buildSitemapXml(base));
  });

  app.get("/robots.txt", (req, res) => {
    const base = `${req.protocol || "http"}://${req.get("host") || "localhost:5173"}`;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.send(`User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${base}/sitemap.xml\n`);
  });

  app.use("/api", createApiLimiter(), routes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();

module.exports = app;
module.exports.createApp = createApp;
