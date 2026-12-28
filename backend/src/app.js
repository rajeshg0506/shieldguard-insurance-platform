const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const { getEnv } = require("./config/env");
const routes = require("./routes");
const { requestIdMiddleware } = require("./middleware/requestId.middleware");
const { requireCsrfIfCookieAuth } = require("./middleware/csrf.middleware");
const { createApiLimiter, createWebhookLimiter, createPublicQuoteLimiter } = require("./middleware/rateLimit.middleware");
const { notFoundHandler, errorHandler } = require("./middleware/error.middleware");
const webhookController = require("./controllers/webhook.controller");
const { buildSitemapXml, getPublicSeoSettings } = require("./routes/public.routes");
const { recordHttpRequest } = require("./utils/metrics");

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
      crossOriginResourcePolicy: { policy: "same-origin" },
      referrerPolicy: { policy: "no-referrer" },
      hsts:
        process.env.NODE_ENV === "production"
          ? { maxAge: 31536000, includeSubDomains: true, preload: true }
          : false,
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          // React renders inline style={{...}} attributes; keep scriptSrc strictly 'self'
          // and restrict inline styles strictly to attributes (no inline <style> blocks).
          styleSrc: ["'self'"],
          styleSrcAttr: ["'unsafe-inline'"],
          imgSrc: ["'self'", "data:"],
          fontSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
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
      allowedHeaders: ["Content-Type", "Authorization", "X-CSRF-Token", "Idempotency-Key"],
      exposedHeaders: ["Content-Disposition", "X-Request-Id"],
    })
  );

  app.use((req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      const durationMs = Date.now() - start;
      if (req.originalUrl.startsWith("/api")) {
        recordHttpRequest({ statusCode: res.statusCode, durationMs });
      }
      if (process.env.NODE_ENV !== "test") {
        require("./utils/logger").info("HTTP request", {
          requestId: req.id || null,
          method: req.method,
          path: req.originalUrl.split("?")[0],
          status: res.statusCode,
          durationMs,
        });
      }
    });
    next();
  });

  // Mount Razorpay webhook strictly BEFORE express.json() so HMAC verifies the untouched raw body.
  app.post(
    "/api/webhooks/razorpay",
    createWebhookLimiter(),
    preValidateRazorpayWebhook,
    express.raw({ type: "application/json", limit: "256kb" }),
    webhookController.handleRazorpayWebhook
  );

  // Strict body limit (8kb) for unauthenticated public quote estimator BEFORE global 1mb JSON parser.
  app.use("/api/public/quote", createPublicQuoteLimiter(), express.json({ limit: "8kb" }));

  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));

  // Enforce CSRF double-submit token on state-changing cookie-authenticated API calls.
  app.use("/api", requireCsrfIfCookieAuth);

  app.get("/sitemap.xml", (_req, res) => {
    const { publicBaseUrl, allowIndexing } = getPublicSeoSettings();
    if (!allowIndexing) res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.send(buildSitemapXml(publicBaseUrl));
  });

  app.get("/robots.txt", (_req, res) => {
    const { publicBaseUrl, allowIndexing } = getPublicSeoSettings();
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    if (!allowIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      return res.send("User-agent: *\nDisallow: /\n");
    }
    return res.send(`User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${publicBaseUrl}/sitemap.xml\n`);
  });

  app.use("/api", createApiLimiter(), routes);

  // Serve built frontend static assets and SPA fallback for clean non-hash URL paths.
  const frontendDist = path.resolve(__dirname, "../../frontend/dist");
  const indexHtmlPath = path.join(frontendDist, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(frontendDist));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      const { allowIndexing } = getPublicSeoSettings();
      if (!allowIndexing) res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.sendFile(indexHtmlPath);
    });
  } else {
    app.get("/", (_req, res) => {
      res.json({
        success: true,
        service: "Insurance Management Platform API",
        version: "2.0.0",
        docs: "/api/health",
      });
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();

module.exports = app;
module.exports.createApp = createApp;
