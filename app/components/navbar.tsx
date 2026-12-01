"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useTheme } from "./ThemeProvider";
import { useCurrency } from "./CurrencyProvider";

const links = [
  { name: "Dashboard", href: "/" },
 
  { name: "Purchase Orders", href: "/po" },
  { name: "Invoices", href: "/invoice" },
  { name: "Vendors", href: "/vendors" },
  { name: "Settings", href: "/settings" },
];

export default function Navbar() {
  const pathname = usePathname();
  const { theme, mounted, toggleTheme } = useTheme();
  const {
    currency,
    setCurrency,
    supportedCurrencies,
    rateDate,
    isStale,
  } = useCurrency();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [currencySearch, setCurrencySearch] = useState("");

  const isActive = (href: string) => {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  const currentCurrMeta =
    supportedCurrencies.find((c) => c.code === currency) || supportedCurrencies[0];

  const filteredCurrencies = supportedCurrencies.filter((c) => {
    const q = currencySearch.trim().toLowerCase();
    if (!q) return true;
    return (
      c.code.toLowerCase().includes(q) ||
      c.name.toLowerCase().includes(q) ||
      c.symbol.toLowerCase().includes(q)
    );
  });

  return (
    <header
      className="border-b border-slate-800 dark:border-[#383838] text-white"
      style={{ backgroundColor: "var(--bg-nav)" }}
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-6">
          <Link
            href="/"
            className="flex items-center gap-2.5 text-lg font-semibold tracking-tight text-white"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-blue-600 dark:bg-[#F97316] text-sm font-bold text-white">
              IV
            </span>
            <span>InvoiceVerify</span>
          </Link>

          <nav className="flex flex-wrap items-center gap-1 sm:gap-1.5">
            {links.map((link) => {
              const active = isActive(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    active
                      ? "bg-slate-800 text-blue-300 dark:bg-[#262626] dark:text-[#FDBA74] dark:ring-1 dark:ring-[#F97316]/40"
                      : "text-slate-300 hover:bg-slate-800 hover:text-white dark:text-[#A3A3A3] dark:hover:bg-[#262626] dark:hover:text-[#FAFAFA]"
                  }`}
                >
                  {link.name}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Top-Right Global Currency Selector & Theme Toggle */}
        <div className="flex items-center gap-2.5">
        

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
            title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 dark:border-[#383838] bg-slate-800/80 dark:bg-[#262626] text-slate-200 hover:border-blue-400 dark:hover:border-[#F97316] dark:text-[#FDBA74]"
          >
            {!mounted || theme === "light" ? (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="h-4 w-4"
              >
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="h-4 w-4"
              >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
