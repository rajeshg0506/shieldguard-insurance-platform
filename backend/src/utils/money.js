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

// Convert a decimal/string/number monetary value into exact integer minor units (paise/cents) as BigInt.
function toMinorUnits(value) {
  if (value === null || value === undefined) return 0n;
  const raw =
    typeof value === "object" && typeof value.toString === "function"
      ? value.toString()
      : String(value);
  const trimmed = raw.trim();
  if (!trimmed) return 0n;

  const negative = trimmed.startsWith("-");
  const unsigned = negative || trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
  if (!/^\d+(\.\d+)?$/.test(unsigned)) {
    throw new Error(`Invalid monetary value: ${raw}`);
  }

  const [whole, frac = ""] = unsigned.split(".");
  const padded = (frac + "00").slice(0, 2);
  let units = BigInt(whole) * 100n + BigInt(padded);
  if (frac.length > 2 && Number(frac[2]) >= 5) {
    units += 1n;
  }
  return negative ? -units : units;
}

function fromMinorUnits(units) {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, "0");
  return Number(`${negative ? "-" : ""}${whole}.${frac}`);
}

function divideMinorUnitsRoundHalfUp(units, divisor) {
  const d = BigInt(divisor);
  if (d <= 0n) throw new Error("Divisor must be positive");
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const quotient = abs / d;
  const remainder = abs % d;
  const rounded = remainder * 2n >= d ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

function formatMinorUnits(units) {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

function multiplyBpsRoundHalfUp(units, bps) {
  const b = BigInt(Math.round(Number(bps)));
  return divideMinorUnitsRoundHalfUp(units * b, 10000);
}

function formatCurrency(amount, currency = "INR") {
  const num = toNumber(amount, 0);
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

module.exports = {
  toNumber,
  roundMoney,
  toMinorUnits,
  fromMinorUnits,
  divideMinorUnitsRoundHalfUp,
  multiplyBpsRoundHalfUp,
  formatMinorUnits,
  formatCurrency,
};
