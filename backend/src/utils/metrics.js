const MAX_SAMPLES = 1000;

const state = {
  startedAtMs: Date.now(),
  requestsTotal: 0,
  errors4xxTotal: 0,
  errors5xxTotal: 0,
  paymentFailuresTotal: 0,
  jobFailuresTotal: 0,
  latenciesMs: [],
  byStatusClass: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0 },
};

function recordHttpRequest({ statusCode, durationMs }) {
  state.requestsTotal += 1;
  const code = Number(statusCode) || 0;
  if (code >= 500) {
    state.errors5xxTotal += 1;
    state.byStatusClass["5xx"] += 1;
  } else if (code >= 400) {
    state.errors4xxTotal += 1;
    state.byStatusClass["4xx"] += 1;
  } else if (code >= 300) {
    state.byStatusClass["3xx"] += 1;
  } else if (code >= 200) {
    state.byStatusClass["2xx"] += 1;
  }

  const ms = Math.max(0, Number(durationMs) || 0);
  if (state.latenciesMs.length >= MAX_SAMPLES) {
    state.latenciesMs.shift();
  }
  state.latenciesMs.push(ms);
}

function recordPaymentFailure() {
  state.paymentFailuresTotal += 1;
}

function recordJobFailure() {
  state.jobFailuresTotal += 1;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function getSnapshot() {
  const sorted = [...state.latenciesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const uptimeSeconds = Math.max(1, Math.round((Date.now() - state.startedAtMs) / 1000));
  return {
    uptimeSeconds,
    requestsTotal: state.requestsTotal,
    requestsPerSecond: Number((state.requestsTotal / uptimeSeconds).toFixed(3)),
    errors4xxTotal: state.errors4xxTotal,
    errors5xxTotal: state.errors5xxTotal,
    errorRate5xx: state.requestsTotal ? Number((state.errors5xxTotal / state.requestsTotal).toFixed(4)) : 0,
    byStatusClass: { ...state.byStatusClass },
    latencyMs: {
      samples: sorted.length,
      avg: sorted.length ? Number((sum / sorted.length).toFixed(2)) : 0,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted.length ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
    },
    paymentFailuresTotal: state.paymentFailuresTotal,
    jobFailuresTotal: state.jobFailuresTotal,
  };
}

function toPrometheus() {
  const s = getSnapshot();
  return [
    "# HELP sg_http_requests_total Total HTTP API requests handled",
    "# TYPE sg_http_requests_total counter",
    `sg_http_requests_total ${s.requestsTotal}`,
    "# HELP sg_http_errors_4xx_total Total 4xx HTTP responses",
    "# TYPE sg_http_errors_4xx_total counter",
    `sg_http_errors_4xx_total ${s.errors4xxTotal}`,
    "# HELP sg_http_errors_5xx_total Total 5xx HTTP responses",
    "# TYPE sg_http_errors_5xx_total counter",
    `sg_http_errors_5xx_total ${s.errors5xxTotal}`,
    "# HELP sg_http_request_duration_ms HTTP request latency percentiles in milliseconds",
    "# TYPE sg_http_request_duration_ms gauge",
    `sg_http_request_duration_ms{quantile="0.5"} ${s.latencyMs.p50}`,
    `sg_http_request_duration_ms{quantile="0.95"} ${s.latencyMs.p95}`,
    `sg_http_request_duration_ms{quantile="0.99"} ${s.latencyMs.p99}`,
    "# HELP sg_payment_failures_total Total payment order/signature/webhook failures",
    "# TYPE sg_payment_failures_total counter",
    `sg_payment_failures_total ${s.paymentFailuresTotal}`,
    "# HELP sg_job_failures_total Total scheduled job failures",
    "# TYPE sg_job_failures_total counter",
    `sg_job_failures_total ${s.jobFailuresTotal}`,
    "",
  ].join("\n");
}

function resetMetricsForTesting() {
  state.startedAtMs = Date.now();
  state.requestsTotal = 0;
  state.errors4xxTotal = 0;
  state.errors5xxTotal = 0;
  state.paymentFailuresTotal = 0;
  state.jobFailuresTotal = 0;
  state.latenciesMs = [];
  state.byStatusClass = { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0 };
}

module.exports = {
  recordHttpRequest,
  recordPaymentFailure,
  recordJobFailure,
  getSnapshot,
  toPrometheus,
  resetMetricsForTesting,
};
