import Decimal from "decimal.js";
import ExchangeRate from "../models/ExchangeRate";
import { normalizeCurrency, SUPPORTED_CURRENCIES } from "./money";

export { SUPPORTED_CURRENCIES };

export interface RateLookupResult {
  from: string;
  to: string;
  rate: number;
  effectiveDate: string;
  provider: string;
  isHistorical: boolean;
  isCached: boolean;
  isStale: boolean;
  warning: string | null;
}

const FRANKFURTER_V2_BASE = "https://api.frankfurter.dev/v2/rates";

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Fetches latest or historical exchange rate via Frankfurter v2 API,
 * caching results in MongoDB ExchangeRate collection.
 * Never fabricates rates or assumes rate = 1 between distinct currencies.
 */
export async function getExchangeRate(params: {
  fromCurrency: string;
  toCurrency: string;
  date?: string | null; // YYYY-MM-DD for historical accounting reconciliation
}): Promise<RateLookupResult | null> {
  const from = normalizeCurrency(params.fromCurrency);
  const to = normalizeCurrency(params.toCurrency);
  const targetDate = params.date ? params.date.slice(0, 10) : todayIsoDate();
  const isHistorical = Boolean(params.date && targetDate < todayIsoDate());

  if (from === to) {
    return {
      from,
      to,
      rate: 1,
      effectiveDate: targetDate,
      provider: "identity",
      isHistorical,
      isCached: true,
      isStale: false,
      warning: null,
    };
  }

  // 1. Check exact date in MongoDB ExchangeRate cache
  const exactCached = await ExchangeRate.findOne({
    baseCurrency: from,
    targetCurrency: to,
    effectiveDate: targetDate,
  }).lean();

  if (exactCached) {
    // For today's display rates, reuse cache if fetched within last 6 hours
    const ageMs = Date.now() - new Date(exactCached.fetchedAt).getTime();
    if (isHistorical || ageMs < 6 * 60 * 60 * 1000) {
      return {
        from,
        to,
        rate: exactCached.rate,
        effectiveDate: exactCached.effectiveDate,
        provider: exactCached.provider,
        isHistorical,
        isCached: true,
        isStale: false,
        warning: null,
      };
    }
  }

  // 2. Fetch from Frankfurter v2 API
  try {
    const url = new URL(FRANKFURTER_V2_BASE);
    url.searchParams.set("base", from);
    url.searchParams.set("quotes", to);
    if (isHistorical) {
      url.searchParams.set("date", targetDate);
    }

    const res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      throw new Error(`Frankfurter API returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as Array<{
      date: string;
      base: string;
      quote: string;
      rate: number;
    }>;

    const match = Array.isArray(data)
      ? data.find((r) => r.base === from && r.quote === to && typeof r.rate === "number")
      : null;

    if (!match || !Number.isFinite(match.rate) || match.rate <= 0) {
      throw new Error(`Exchange rate ${from} -> ${to} not returned by Frankfurter`);
    }

    const effectiveDate = match.date || targetDate;

    await ExchangeRate.findOneAndUpdate(
      { baseCurrency: from, targetCurrency: to, effectiveDate },
      {
        $set: {
          rate: match.rate,
          provider: "frankfurter",
          isHistorical,
          fetchedAt: new Date(),
        },
      },
      { upsert: true }
    );

    return {
      from,
      to,
      rate: match.rate,
      effectiveDate,
      provider: "frankfurter",
      isHistorical,
      isCached: false,
      isStale: false,
      warning: null,
    };
  } catch (err) {
    // 3. Fallback to most recent cached rate in MongoDB if API is unavailable
    const fallbackCached = await ExchangeRate.findOne({
      baseCurrency: from,
      targetCurrency: to,
    })
      .sort({ effectiveDate: -1 })
      .lean();

    if (fallbackCached) {
      return {
        from,
        to,
        rate: fallbackCached.rate,
        effectiveDate: fallbackCached.effectiveDate,
        provider: fallbackCached.provider,
        isHistorical,
        isCached: true,
        isStale: true,
        warning: `Frankfurter API unavailable (${err instanceof Error ? err.message : "network error"}). Using cached reference rate from ${fallbackCached.effectiveDate}.`,
      };
    }

    return null;
  }
}

/**
 * Fetches reference rates from `baseCurrency` (default INR) to all supported currencies
 * for dashboard display conversion, with MongoDB cache fallback.
 */
export async function getAllReferenceRates(baseCurrency = "INR"): Promise<{
  base: string;
  effectiveDate: string;
  provider: string;
  isStale: boolean;
  warning: string | null;
  rates: Record<string, number>;
}> {
  const base = normalizeCurrency(baseCurrency);
  const quotes = SUPPORTED_CURRENCIES.map((c) => c.code).filter((c) => c !== base);
  const today = todayIsoDate();

  // Check if all quotes were cached recently today
  const cachedToday = await ExchangeRate.find({
    baseCurrency: base,
    effectiveDate: today,
  }).lean();

  if (cachedToday.length >= quotes.length) {
    const newest = Math.min(...cachedToday.map((c) => new Date(c.fetchedAt).getTime()));
    if (Date.now() - newest < 6 * 60 * 60 * 1000) {
      const rates: Record<string, number> = { [base]: 1 };
      for (const c of cachedToday) rates[c.targetCurrency] = c.rate;
      return {
        base,
        effectiveDate: today,
        provider: "frankfurter (cached)",
        isStale: false,
        warning: null,
        rates,
      };
    }
  }

  try {
    const url = `${FRANKFURTER_V2_BASE}?base=${encodeURIComponent(base)}&quotes=${encodeURIComponent(quotes.join(","))}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: "application/json" },
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = (await res.json()) as Array<{
      date: string;
      base: string;
      quote: string;
      rate: number;
    }>;

    const rates: Record<string, number> = { [base]: 1 };
    let effectiveDate = today;

    for (const row of rows) {
      if (row.quote && typeof row.rate === "number" && row.rate > 0) {
        rates[row.quote] = row.rate;
        if (row.date) effectiveDate = row.date;
        await ExchangeRate.findOneAndUpdate(
          { baseCurrency: base, targetCurrency: row.quote, effectiveDate },
          {
            $set: {
              rate: row.rate,
              provider: "frankfurter",
              isHistorical: false,
              fetchedAt: new Date(),
            },
          },
          { upsert: true }
        );
      }
    }

    return {
      base,
      effectiveDate,
      provider: "frankfurter",
      isStale: false,
      warning: null,
      rates,
    };
  } catch (err) {
    // Fallback to latest cached rates per quote
    const rates: Record<string, number> = { [base]: 1 };
    let latestDate = "";
    for (const q of quotes) {
      const cached = await ExchangeRate.findOne({ baseCurrency: base, targetCurrency: q })
        .sort({ effectiveDate: -1 })
        .lean();
      if (cached) {
        rates[q] = cached.rate;
        if (!latestDate || cached.effectiveDate > latestDate) {
          latestDate = cached.effectiveDate;
        }
      }
    }

    return {
      base,
      effectiveDate: latestDate || "Unavailable",
      provider: "frankfurter (stale cache)",
      isStale: true,
      warning: `Live exchange-rate lookup failed (${err instanceof Error ? err.message : "error"}). ${latestDate ? `Showing cached rates from ${latestDate}.` : "No cached rates available."}`,
      rates,
    };
  }
}

export function convertAmountDecimal(
  amount: number | null | undefined,
  rate: number
): number {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return 0;
  }
  return new Decimal(amount).times(new Decimal(rate)).toDecimalPlaces(2).toNumber();
}
