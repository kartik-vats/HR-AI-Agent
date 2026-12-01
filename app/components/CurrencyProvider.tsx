"use client";

import React, { createContext, useContext, useEffect, useState, useCallback, useSyncExternalStore } from "react";
import Decimal from "decimal.js";
import { formatMoney, normalizeCurrency, SUPPORTED_CURRENCIES } from "../lib/money";

interface CurrencyContextValue {
  currency: string;
  setCurrency: (code: string) => void;
  ratesFromInr: Record<string, number>;
  rateDate: string | null;
  isStale: boolean;
  rateWarning: string | null;
  convertFromInr: (amountInr: number | null | undefined) => number | null;
  formatFromInr: (amountInr: number | null | undefined) => string;
  convertAmount: (
    amount: number | null | undefined,
    fromCurrency: string | null | undefined
  ) => number | null;
  formatAny: (
    amount: number | null | undefined,
    fromCurrency: string | null | undefined
  ) => string;
  supportedCurrencies: typeof SUPPORTED_CURRENCIES;
}

const CurrencyContext = createContext<CurrencyContextValue>({
  currency: "INR",
  setCurrency: () => {},
  ratesFromInr: { INR: 1 },
  rateDate: null,
  isStale: false,
  rateWarning: null,
  convertFromInr: (v) => (v ?? null),
  formatFromInr: (v) => formatMoney(v, "INR"),
  convertAmount: (v) => (v ?? null),
  formatAny: (v, c) => formatMoney(v, c || "INR"),
  supportedCurrencies: SUPPORTED_CURRENCIES,
});

const STORAGE_KEY = "iv_currency";
const currencyListeners = new Set<() => void>();

function subscribeCurrency(callback: () => void) {
  currencyListeners.add(callback);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) callback();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    currencyListeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function getCurrencySnapshot(): string {
  if (typeof window === "undefined") return "INR";
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved ? normalizeCurrency(saved) : "INR";
}

function getServerCurrencySnapshot(): string {
  return "INR";
}

export function CurrencyProvider({ children }: { children: React.ReactNode }) {
  const currency = useSyncExternalStore(
    subscribeCurrency,
    getCurrencySnapshot,
    getServerCurrencySnapshot
  );
  const [ratesFromInr, setRatesFromInr] = useState<Record<string, number>>({ INR: 1 });
  const [rateDate, setRateDate] = useState<string | null>(null);
  const [isStale, setIsStale] = useState<boolean>(false);
  const [rateWarning, setRateWarning] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadRates() {
      try {
        const res = await fetch("/api/currency/rates?base=INR", { cache: "no-store" });
        const data = await res.json();
        if (!active || !res.ok || !data.success) return;
        setRatesFromInr(data.rates || { INR: 1 });
        setRateDate(data.effectiveDate || null);
        setIsStale(Boolean(data.isStale));
        setRateWarning(data.warning || null);
      } catch {
        if (active) {
          setIsStale(true);
          setRateWarning("Could not refresh reference exchange rates.");
        }
      }
    }
    void loadRates();
    return () => {
      active = false;
    };
  }, []);

  const setCurrency = useCallback((code: string) => {
    const norm = normalizeCurrency(code);
    localStorage.setItem(STORAGE_KEY, norm);
    currencyListeners.forEach((l) => l());
  }, []);

  const convertFromInr = useCallback(
    (amountInr: number | null | undefined): number | null => {
      if (amountInr === null || amountInr === undefined || !Number.isFinite(amountInr)) {
        return null;
      }
      if (currency === "INR") {
        return new Decimal(amountInr).toDecimalPlaces(2).toNumber();
      }
      const rate = ratesFromInr[currency];
      if (!rate || rate <= 0) return null;
      return new Decimal(amountInr).times(rate).toDecimalPlaces(2).toNumber();
    },
    [currency, ratesFromInr]
  );

  const formatFromInr = useCallback(
    (amountInr: number | null | undefined): string => {
      if (amountInr === null || amountInr === undefined || !Number.isFinite(amountInr)) {
        return "—";
      }
      if (currency === "INR") {
        return formatMoney(amountInr, "INR");
      }
      const converted = convertFromInr(amountInr);
      if (converted === null) {
        return `${formatMoney(amountInr, "INR")} (FX unavailable)`;
      }
      return formatMoney(converted, currency);
    },
    [currency, convertFromInr]
  );

  const convertAmount = useCallback(
    (
      amount: number | null | undefined,
      fromCurrency: string | null | undefined
    ): number | null => {
      if (amount === null || amount === undefined || !Number.isFinite(amount)) {
        return null;
      }
      const from = normalizeCurrency(fromCurrency || "INR");
      if (from === currency) {
        return new Decimal(amount).toDecimalPlaces(2).toNumber();
      }
      const rateFromInrToSource = from === "INR" ? 1 : ratesFromInr[from];
      const rateFromInrToTarget = currency === "INR" ? 1 : ratesFromInr[currency];
      if (!rateFromInrToSource || !rateFromInrToTarget) return null;
      return new Decimal(amount)
        .div(rateFromInrToSource)
        .times(rateFromInrToTarget)
        .toDecimalPlaces(2)
        .toNumber();
    },
    [currency, ratesFromInr]
  );

  const formatAny = useCallback(
    (
      amount: number | null | undefined,
      fromCurrency: string | null | undefined
    ): string => {
      if (amount === null || amount === undefined || !Number.isFinite(amount)) {
        return "—";
      }
      const from = normalizeCurrency(fromCurrency || "INR");
      if (from === currency) {
        return formatMoney(amount, currency);
      }
      const converted = convertAmount(amount, from);
      if (converted === null) {
        return formatMoney(amount, from);
      }
      return formatMoney(converted, currency);
    },
    [currency, convertAmount]
  );

  return (
    <CurrencyContext.Provider
      value={{
        currency,
        setCurrency,
        ratesFromInr,
        rateDate,
        isStale,
        rateWarning,
        convertFromInr,
        formatFromInr,
        convertAmount,
        formatAny,
        supportedCurrencies: SUPPORTED_CURRENCIES,
      }}
    >
      {children}
    </CurrencyContext.Provider>
  );
}

export function useCurrency() {
  return useContext(CurrencyContext);
}
