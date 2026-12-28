// Optional k6 load test script for ShieldGuard (run on a staging host or local Docker stack).
// Usage: k6 run -e BASE_URL=https://localhost -e AUTH_EMAIL=... -e AUTH_PASSWORD=... infra/load-test/k6-load-test.js
import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
  stages: [
    { duration: "15s", target: 10 },
    { duration: "30s", target: 25 },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    http_req_duration: ["p(95)<500"],
    http_req_failed: ["rate<0.05"],
  },
};

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:5000";

export default function () {
  const quoteRes = http.post(
    `${BASE_URL}/api/public/quote`,
    JSON.stringify({ policyType: "Health", coverageAmount: 500000, age: 30 }),
    { headers: { "Content-Type": "application/json" } }
  );
  check(quoteRes, { "quote 200 or 429": (r) => r.status === 200 || r.status === 429 });
  sleep(0.5);
}
