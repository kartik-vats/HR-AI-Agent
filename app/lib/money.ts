/**
 * Safe integer minor-unit currency utilities (e.g., paise for INR, cents for USD).
 * Avoids floating-point rounding bugs in financial comparisons and balance tracking.
 */

export const SUPPORTED_CURRENCIES = [
  { code: "INR", symbol: "₹", name: "Indian Rupee" },
  { code: "USD", symbol: "$", name: "US Dollar" },
  { code: "EUR", symbol: "€", name: "Euro" },
  { code: "GBP", symbol: "£", name: "British Pound" },
  { code: "AED", symbol: "د.إ", name: "UAE Dirham" },
  { code: "JPY", symbol: "¥", name: "Japanese Yen" },
  { code: "CAD", symbol: "CA$", name: "Canadian Dollar" },
  { code: "AUD", symbol: "A$", name: "Australian Dollar" },
  { code: "SGD", symbol: "S$", name: "Singapore Dollar" },
] as const;

const ZERO_DECIMAL_CURRENCIES = new Set(["JPY", "KRW", "VND"]);

export function getMinorFactor(currency?: string | null): number {
  const code = (currency || "INR").trim().toUpperCase();
  return ZERO_DECIMAL_CURRENCIES.has(code) ? 1 : 100;
}

export function toMinor(amount: number | null | undefined, currency?: string | null): number {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return 0;
  }
  const factor = getMinorFactor(currency);
  return Math.round(amount * factor);
}

export function fromMinor(minor: number | null | undefined, currency?: string | null): number {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) {
    return 0;
  }
  const factor = getMinorFactor(currency);
  return Number((minor / factor).toFixed(factor === 1 ? 0 : 2));
}

export function normalizeCurrency(currency?: string | null): string {
  if (!currency) return "INR";
  const c = currency.trim().toUpperCase();
  if (c === "₹" || c === "RS" || c === "RS." || c === "RUPEES") return "INR";
  if (c === "$" || c === "US$") return "USD";
  if (c === "€") return "EUR";
  if (c === "£") return "GBP";
  return c;
}

export function formatMoney(amount: number | null | undefined, currency?: string | null): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return "—";
  }
  const code = normalizeCurrency(currency);
  try {
    const locale = code === "INR" ? "en-IN" : "en-US";
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${code} ${amount.toFixed(2)}`;
  }
}

/**
 * Checks whether |actualMinor - expectedMinor| is within tolerancePercent of expectedMinor
 * using exact integer arithmetic.
 * Formula: |actual - expected| * 10000 <= expected * Math.round(tolerancePercent * 100)
 */
export function isWithinToleranceMinor(
  expectedMinor: number,
  actualMinor: number,
  tolerancePercent: number
): { within: boolean; diffMinor: number; diffPercent: number; maxAllowedMinor: number } {
  const diffMinor = actualMinor - expectedMinor;
  const absDiffMinor = Math.abs(diffMinor);

  if (expectedMinor <= 0) {
    return {
      within: absDiffMinor === 0,
      diffMinor,
      diffPercent: absDiffMinor === 0 ? 0 : 100,
      maxAllowedMinor: 0,
    };
  }

  // Basis points of tolerance: 2% => 200 bps (out of 10,000)
  const toleranceBps = Math.round(Math.max(0, tolerancePercent) * 100);
  const within = absDiffMinor * 10000 <= expectedMinor * toleranceBps;
  const maxAllowedMinor = Math.floor((expectedMinor * toleranceBps) / 10000);
  const diffPercent = Number(((absDiffMinor / expectedMinor) * 100).toFixed(2));

  return { within, diffMinor, diffPercent, maxAllowedMinor };
}
