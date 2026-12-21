import { formatCurrency, formatShortCurrency } from "../utils/format";

export function RevenueClaimsChart({ series = [] }) {
  if (!series.length) {
    return <div className="empty-state">No monthly data yet.</div>;
  }

  const maxVal = Math.max(
    100,
    ...series.map((d) => Math.max(Number(d.revenue || 0), Number(d.claims || 0)))
  );
  const height = 220;
  const chartBottom = 185;
  const chartTop = 18;
  const plotHeight = chartBottom - chartTop;
  const groupWidth = 84;
  const svgWidth = series.length * groupWidth + 56;

  return (
    <div>
      <div className="chart-legend" style={{ marginBottom: 12 }}>
        <span>
          <span className="legend-dot" style={{ background: "#059669" }} />
          Collected Revenue
        </span>
        <span>
          <span className="legend-dot" style={{ background: "#f59e0b" }} />
          Claims Submitted
        </span>
      </div>
      <div style={{ width: "100%", overflowX: "auto" }}>
        <svg viewBox={`0 0 ${svgWidth} ${height}`} style={{ width: "100%", minWidth: 380, height: 220 }}>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = chartBottom - t * plotHeight;
            return (
              <g key={t}>
                <line x1="48" x2={svgWidth - 8} y1={y} y2={y} stroke="#e2e8f0" strokeDasharray={t === 0 ? "" : "3 3"} />
                <text x="42" y={y + 4} textAnchor="end" fontSize="10" fill="#64748b">
                  {formatShortCurrency(maxVal * t)}
                </text>
              </g>
            );
          })}

          {series.map((point, idx) => {
            const baseX = 58 + idx * groupWidth;
            const revHeight = (Number(point.revenue || 0) / maxVal) * plotHeight;
            const clmHeight = (Number(point.claims || 0) / maxVal) * plotHeight;

            return (
              <g key={point.key || point.label}>
                <rect
                  x={baseX}
                  y={chartBottom - revHeight}
                  width="22"
                  height={Math.max(revHeight, 2)}
                  rx="4"
                  fill="#059669"
                >
                  <title>{`${point.label} Revenue: ${formatCurrency(point.revenue)}`}</title>
                </rect>
                <rect
                  x={baseX + 28}
                  y={chartBottom - clmHeight}
                  width="22"
                  height={Math.max(clmHeight, 2)}
                  rx="4"
                  fill="#f59e0b"
                >
                  <title>{`${point.label} Claims: ${formatCurrency(point.claims)}`}</title>
                </rect>
                <text
                  x={baseX + 25}
                  y={chartBottom + 18}
                  textAnchor="middle"
                  fontSize="11"
                  fill="#475569"
                  fontWeight="500"
                >
                  {point.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function BreakdownBars({ items = [], colors = {} }) {
  const total = items.reduce((sum, item) => sum + Number(item.value || 0), 0);
  const fallbackPalette = ["#059669", "#2563eb", "#d97706", "#e11d48", "#6366f1", "#64748b"];

  if (!items.length || total === 0) {
    return (
      <div style={{ color: "var(--text-muted)", fontSize: 13.5, padding: "18px 0" }}>
        No records available yet.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {items.map((item, idx) => {
        const pct = Math.round((Number(item.value || 0) / total) * 100);
        const color = colors[item.key] || fallbackPalette[idx % fallbackPalette.length];
        return (
          <div key={item.label}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 13,
                marginBottom: 5,
              }}
            >
              <span style={{ fontWeight: 500, color: "var(--text-secondary)" }}>{item.label}</span>
              <span style={{ fontWeight: 700 }}>
                {item.value} <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>({pct}%)</span>
              </span>
            </div>
            <div
              style={{
                height: 8,
                borderRadius: 999,
                background: "#e2e8f0",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${pct}%`,
                  height: "100%",
                  borderRadius: 999,
                  background: color,
                  transition: "width 0.3s ease",
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
