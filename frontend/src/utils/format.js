export function formatCurrency(value) {
  const num = Number(value ?? 0);
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(num) ? num : 0);
}

export function formatShortCurrency(value) {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return "₹0";
  const abs = Math.abs(num);
  const sign = num < 0 ? "-" : "";
  if (abs >= 10_000_000) return `${sign}₹${(abs / 10_000_000).toFixed(2)}Cr`;
  if (abs >= 100_000) return `${sign}₹${(abs / 100_000).toFixed(2)}L`;
  if (abs >= 1_000) return `${sign}₹${(abs / 1_000).toFixed(1)}K`;
  return `${sign}₹${abs.toFixed(0)}`;
}

export function formatDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { year: "numeric", month: "short", day: "numeric" });
}

export function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDateInput(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

export function formatFileSize(bytes) {
  const num = Number(bytes || 0);
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function getInitials(name = "") {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("") || "U";
}

export function statusVariant(status) {
  switch (status) {
    case "ACTIVE":
    case "APPROVED":
    case "PARTIALLY_APPROVED":
    case "PAID":
    case "REFUND_PAID":
    case "VERIFIED":
    case "CONVERTED":
    case "EARNED":
    case "SETTLED":
    case "RESOLVED":
    case "COMPLETED":
    case "PARTIALLY_COMPLETED":
      return "success";
    case "UNDER_REVIEW":
    case "ASSESSMENT":
    case "INFO_REQUESTED":
    case "SUBMITTED":
    case "UPCOMING":
    case "CLOSED":
    case "IN_PROGRESS":
    case "IN_REVIEW":
      return "info";
    case "PENDING":
    case "OPEN":
    case "INTIMATED":
    case "DOCUMENTS_PENDING":
    case "PENDING_REVIEW":
    case "PENDING_PAYMENT":
    case "PAYOUT_PENDING":
    case "APPROVED_PENDING_PAYOUT":
    case "DUE":
    case "SECOND_APPROVAL_REQUIRED":
    case "GRACE":
      return "warn";
    case "OVERDUE":
    case "REJECTED":
    case "CANCELLED":
    case "LAPSED":
    case "REVOKED":
    case "EXPIRED":
    case "ESCALATED":
      return "danger";
    default:
      return "neutral";
  }
}
