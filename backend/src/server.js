require("dotenv").config();

const { getEnv } = require("./config/env");
const { disconnectDatabase } = require("./config/database");
const { createApp } = require("./app");
const logger = require("./utils/logger");

let server;
let shuttingDown = false;

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info("Graceful shutdown initiated", { signal });

  const forceExitTimer = setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10_000);
  forceExitTimer.unref?.();

  try {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await disconnectDatabase();
    logger.info("Shutdown complete");
    process.exit(exitCode);
  } catch (err) {
    logger.error("Error during shutdown", { error: err.message });
    process.exit(1);
  }
}

function bootstrap() {
  const env = getEnv();
  const app = createApp();

  server = app.listen(env.PORT, () => {
    logger.info("Insurance Management Platform API started", {
      url: `http://localhost:${env.PORT}`,
      environment: env.NODE_ENV,
      trustProxy: env.TRUST_PROXY,
    });
  });

  // Explicit HTTP timeouts to prevent slowloris / hung-socket exhaustion.
  server.requestTimeout = 30_000;
  server.headersTimeout = 35_000;
  server.keepAliveTimeout = 65_000;

  server.on("error", (err) => {
    logger.error("HTTP server error", { error: err.message, code: err.code });
    process.exit(1);
  });

  process.on("SIGINT", () => shutdown("SIGINT", 0));
  process.on("SIGTERM", () => shutdown("SIGTERM", 0));
  process.on("unhandledRejection", (reason) => {
    logger.error("Unhandled promise rejection", {
      error: reason instanceof Error ? reason.message : String(reason),
    });
  });
  process.on("uncaughtException", (err) => {
    logger.error("Uncaught exception", { error: err.message, stack: err.stack });
    shutdown("uncaughtException", 1);
  });
}

bootstrap();
