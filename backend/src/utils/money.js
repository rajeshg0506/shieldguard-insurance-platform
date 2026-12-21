function toNumber(value, fallback = 0) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "number") return Number.isFinite(value) ? roundMoney(value) : fallback;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? roundMoney(parsed) : fallback;
  }
  if (typeof value.toNumber === "function") {
    const parsed = value.toNumber();
    return Number.isFinite(parsed) ? roundMoney(parsed) : fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? roundMoney(parsed) : fallback;
}

function roundMoney(amount) {
  return Math.round((Number(amount) + Number.EPSILON) * 100) / 100;
}

function formatCurrency(amount, currency = "USD") {
  const num = toNumber(amount, 0);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

module.exports = {
  toNumber,
  roundMoney,
  formatCurrency,
};
