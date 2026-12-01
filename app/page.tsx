"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { StatusBadge } from "./components/StatusBadge";
import { useCurrency } from "./components/CurrencyProvider";
import { FinancialBarChart, SimplePieChart } from "./components/Charts";
import { formatMoney } from "./lib/money";

interface AnalyticsData {
  financialOverview: {
    totalPOValueInr: number;
    totalInvoicedValueInr: number;
    totalApprovedValueInr: number;
    totalPaidValueInr: number;
    totalOutstandingPayableInr: number;
    totalOverduePayableInr: number;
    remainingUninvoicedPOValueInr: number;
    amountPendingApprovalInr: number;
    totalRejectedValueInr: number;
    totalPotentialExposureInr: number;
  };
  paymentOverview: {
    fullyPaidCount: number;
    partiallyPaidCount: number;
    unpaidApprovedCount: number;
    overdueCount: number;
    upcomingPaymentsCount: number;
    upcomingPaymentsValueInr: number;
  };
  pendingWork: {
    openPOs: number;
    partiallyInvoicedPOs: number;
    fullyInvoicedPOs: number;
    posWithoutInvoices: number;
    overInvoicedPOs: number;
    unmatchedInvoices: number;
    needsReviewInvoices: number;
    failedExtractionInvoices: number;
    unregisteredVendorsCount: number;
    fulfillment: {
      orderedQuantityTotal: number;
      deliveredQuantityTotal: number;
      remainingDeliveryQuantity: number;
      pendingDeliveriesCount: number;
      partiallyFulfilledOrdersCount: number;
      completedDeliveriesCount: number;
      fulfillmentUnavailableCount: number;
    };
  };
  charts: {
    decisionBreakdown: Array<{ name: string; valueInr: number; count: number }>;
    paidVsOutstanding: Array<{ name: string; valueInr: number }>;
    monthlyTrends: Array<{
      month: string;
      invoicedInr: number;
      approvedInr: number;
      paidInr: number;
      outstandingInr: number;
    }>;
  };
  insights: string[];
  actionRequired: Array<{
    id: string;
    priority: "HIGH" | "MEDIUM" | "LOW";
    category: string;
    title: string;
    detail: string;
    amountInr: number | null;
    href: string;
    recommendedAction: string;
  }>;
  recentActivity: Array<{
    _id: string;
    invoiceNumber: string | null;
    vendorName: string | null;
    matchedPoNumber: string | null;
    poNumber: string | null;
    totalAmount: number | null;
    originalCurrency: string | null;
    currency: string | null;
    normalizedTotalAmount: number | null;
    decision: string;
    paymentStatus?: string;
    extractionStatus?: string;
    extractionEngine?: string;
    sourceFileName: string;
  }>;
  poSummaryList: Array<{
    _id: string;
    poNumber: string;
    vendorName: string;
    totalAmount: number;
    remainingAmount: number;
    currency: string;
    status: string;
  }>;
  missingRateCurrencies: string[];
}

const SAMPLE_FILES = [
  { name: "PO-2026-101_Apex_Industrial.pdf", label: "PO-2026-101 (PDF, ₹100,000)", tag: "PO" },
  { name: "INV-101-A_Partial_40k.pdf", label: "Printed Partial Invoice ₹40,000 (PDF)", tag: "Approved" },
  { name: "INV-101-B_Partial_35k.docx", label: "Partial Invoice ₹35,000 (DOCX)", tag: "Approved" },
  { name: "INV-101-C_OverInvoice_30k.pdf", label: "Cumulative Over-Invoicing ₹30,000 (PDF)", tag: "Rejected" },
  { name: "INV-202_Missing_PO_Ref.pdf", label: "Missing PO Reference (PDF)", tag: "Needs Review" },
  { name: "INV-101-A_Scanned_Duplicate.png", label: "Scanned Duplicate Copy (PNG OCR)", tag: "Duplicate" },
  { name: "INV-401_Handwritten_Sample.png", label: "Handwritten Invoice Sample (PNG)", tag: "Multimodal" },
  { name: "INV-402_Blurry_LowContrast.png", label: "Blurry & Low-Contrast Invoice (PNG)", tag: "Preprocess" },
  { name: "INV-403_USD_CrossCurrency.pdf", label: "USD Cross-Currency Invoice (PDF)", tag: "FX Convert" },
  { name: "PO_Procurement_Batch.xlsx", label: "Procurement Batch (XLSX)", tag: "XLSX" },
];

export default function DashboardPage() {
  const { formatFromInr, currency, rateDate, rateWarning } = useCurrency();
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [demoLoading, setDemoLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch("/api/analytics", { cache: "no-store" });
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || "Failed to load dashboard");
        }
        if (active) setData(json);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load dashboard");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [refreshKey]);

  const handleLoadDemo = async () => {
    setDemoLoading(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/demo", { method: "POST" });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Failed to load demo data");
      setMessage(json.message || "Synthetic demo data loaded.");
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load demo data");
    } finally {
      setDemoLoading(false);
    }
  };

  const handleResetDemo = async () => {
    setDemoLoading(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/demo", { method: "DELETE" });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Failed to clear demo data");
      setMessage("Synthetic demo data cleared.");
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear demo data");
    } finally {
      setDemoLoading(false);
    }
  };

  const fin = data?.financialOverview;
  const pay = data?.paymentOverview;
  const pending = data?.pendingWork;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-[#FAFAFA]">
            Executive Procurement &amp; AP Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#A3A3A3]">
            Showing financial obligations in{" "}
            <span className="font-semibold text-slate-900 dark:text-[#FDBA74]">{currency}</span>
            {rateDate && currency !== "INR" ? ` (Frankfurter reference rate: ${rateDate})` : ""}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/invoice"
            className="app-btn-primary rounded-md px-4 py-2 text-sm font-medium"
          >
            Upload Invoices
          </Link>
          <Link
            href="/impact"
            className="app-card px-4 py-2 text-sm font-medium text-slate-700 dark:text-[#FAFAFA] hover:opacity-80"
          >
            Business Impact →
          </Link>
          <button
            onClick={handleLoadDemo}
            disabled={demoLoading}
            className="rounded-md bg-slate-900 dark:bg-[#383838] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {demoLoading ? "Working..." : "Load Demo Data"}
          </button>
          <button
            onClick={handleResetDemo}
            disabled={demoLoading}
            className="app-card px-3 py-2 text-sm font-medium text-slate-600 dark:text-[#A3A3A3] hover:opacity-80 disabled:opacity-50"
          >
            Clear Demo
          </button>
        </div>
      </div>

      {rateWarning && (
        <div className="rounded-md border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200">
          {rateWarning}
        </div>
      )}
      {data?.missingRateCurrencies && data.missingRateCurrencies.length > 0 && (
        <div className="rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-xs text-rose-900 dark:text-rose-200">
          Exchange rates unavailable for: {data.missingRateCurrencies.join(", ")}. Excluded from converted totals rather than assuming rate 1.
        </div>
      )}
      {message && (
        <div className="rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-800 dark:text-rose-200">
          {error}
        </div>
      )}

      {/* 5.1 Financial Summary Cards (Clickable Drill-Down) */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Link
          href="/po"
          title="Sum of all active Purchase Orders normalized to base currency"
          className="app-card p-4 hover:border-blue-400 dark:hover:border-[#F97316] transition-colors"
        >
          <p className="text-xs font-medium uppercase text-slate-500 dark:text-[#A3A3A3]">
            Committed PO Value
          </p>
          <p className="mt-2 text-xl font-bold text-slate-900 dark:text-[#FAFAFA]">
            {loading ? "—" : formatFromInr(fin?.totalPOValueInr)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-[#A3A3A3]">
            Uninvoiced: {loading ? "—" : formatFromInr(fin?.remainingUninvoicedPOValueInr)}
          </p>
        </Link>

        <Link
          href="/invoice"
          title="Gross value of all submitted invoices"
          className="app-card p-4 hover:border-blue-400 dark:hover:border-[#F97316] transition-colors"
        >
          <p className="text-xs font-medium uppercase text-slate-500 dark:text-[#A3A3A3]">
            Total Invoiced / Approved
          </p>
          <p className="mt-2 text-xl font-bold text-slate-900 dark:text-[#FAFAFA]">
            {loading ? "—" : formatFromInr(fin?.totalInvoicedValueInr)}
          </p>
          <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">
            Approved: {loading ? "—" : formatFromInr(fin?.totalApprovedValueInr)}
          </p>
        </Link>

        <Link
          href="/impact"
          title="Recorded payments vs approved unpaid balance"
          className="app-card p-4 hover:border-blue-400 dark:hover:border-[#F97316] transition-colors"
        >
          <p className="text-xs font-medium uppercase text-emerald-700 dark:text-emerald-400">
            Total Paid
          </p>
          <p className="mt-2 text-xl font-bold text-emerald-700 dark:text-emerald-400">
            {loading ? "—" : formatFromInr(fin?.totalPaidValueInr)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-[#A3A3A3]">
            {pay?.fullyPaidCount ?? 0} paid · {pay?.partiallyPaidCount ?? 0} partial
          </p>
        </Link>

        <Link
          href="/impact"
          title="Approved invoice balances awaiting payment, plus overdue invoices"
          className="app-card p-4 hover:border-blue-400 dark:hover:border-[#F97316] transition-colors"
        >
          <p className="text-xs font-medium uppercase text-amber-700 dark:text-[#FDBA74]">
            Outstanding / Overdue
          </p>
          <p className="mt-2 text-xl font-bold text-amber-700 dark:text-[#FDBA74]">
            {loading ? "—" : formatFromInr(fin?.totalOutstandingPayableInr)}
          </p>
          <p className="mt-1 text-xs text-rose-700 dark:text-rose-400">
            Overdue: {loading ? "—" : formatFromInr(fin?.totalOverduePayableInr)} ({pay?.overdueCount ?? 0})
          </p>
        </Link>

        <Link
          href="/invoice?decision=NEEDS_REVIEW"
          title="Invoices awaiting review and potential financial exposure flagged"
          className="app-card p-4 hover:border-blue-400 dark:hover:border-[#F97316] transition-colors"
        >
          <p className="text-xs font-medium uppercase text-rose-700 dark:text-rose-400">
            Pending Review &amp; Exposure
          </p>
          <p className="mt-2 text-xl font-bold text-rose-700 dark:text-rose-400">
            {loading ? "—" : formatFromInr(fin?.amountPendingApprovalInr)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-[#A3A3A3]">
            Exposure: {loading ? "—" : formatFromInr(fin?.totalPotentialExposureInr)}
          </p>
        </Link>
      </section>

      {/* 5.4 Business Insights & 5.5 Prioritized Action Required */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="app-card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
              Business Insights
            </h2>
            <span className="text-xs text-slate-500 dark:text-[#A3A3A3]">
              Deterministic metrics
            </span>
          </div>
          <ul className="space-y-2.5 text-sm text-slate-700 dark:text-[#FAFAFA]">
            {(data?.insights || []).map((line, i) => (
              <li
                key={i}
                className="flex items-start gap-2.5 rounded-md app-subtle border p-3"
              >
                <span className="mt-0.5 text-blue-600 dark:text-[#F97316] font-bold">•</span>
                <span>{line}</span>
              </li>
            ))}
          </ul>

          {/* Payment & Pending Work Quick Snapshot */}
          <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-200 dark:border-[#383838] pt-4 text-xs">
            <div className="rounded-md app-subtle border p-3">
              <div className="font-semibold text-slate-800 dark:text-[#FAFAFA]">
                Procurement Progress
              </div>
              <p className="mt-1 text-slate-600 dark:text-[#A3A3A3]">
                Open POs: {pending?.openPOs ?? 0} · Partial: {pending?.partiallyInvoicedPOs ?? 0} · Closed:{" "}
                {pending?.fullyInvoicedPOs ?? 0}
              </p>
              <p className="mt-0.5 text-slate-600 dark:text-[#A3A3A3]">
                POs w/o invoices: {pending?.posWithoutInvoices ?? 0} · Needs Review:{" "}
                {pending?.needsReviewInvoices ?? 0}
              </p>
            </div>
            <div className="rounded-md app-subtle border p-3">
              <div className="font-semibold text-slate-800 dark:text-[#FAFAFA]">
                Goods Receipt / Delivery
              </div>
              {pending &&
              pending.fulfillment.fulfillmentUnavailableCount ===
                pending.openPOs +
                  pending.partiallyInvoicedPOs +
                  pending.fullyInvoicedPOs ? (
                <p className="mt-1 text-slate-600 dark:text-[#A3A3A3]">
                  Physical delivery counts not yet recorded (invoicing tracked independently).
                </p>
              ) : (
                <p className="mt-1 text-slate-600 dark:text-[#A3A3A3]">
                  Delivered {pending?.fulfillment.deliveredQuantityTotal ?? 0} /{" "}
                  {pending?.fulfillment.orderedQuantityTotal ?? 0} units (
                  {pending?.fulfillment.pendingDeliveriesCount ?? 0} pending)
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Action Required */}
        <div className="app-card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
              Action Required
            </h2>
            <span className="text-xs text-slate-500 dark:text-[#A3A3A3]">
              Prioritized queue
            </span>
          </div>
          {!data?.actionRequired || data.actionRequired.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 dark:text-[#A3A3A3]">
              No urgent action items right now.
            </div>
          ) : (
            <div className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
              {data.actionRequired.map((item) => (
                <Link
                  key={item.id}
                  href={item.href}
                  className="block rounded-md border border-slate-200 dark:border-[#383838] p-3 hover:border-blue-400 dark:hover:border-[#F97316]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-[#A3A3A3]">
                      {item.category}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                        item.priority === "HIGH"
                          ? "bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300"
                          : item.priority === "MEDIUM"
                            ? "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                            : "bg-slate-100 text-slate-700 dark:bg-neutral-800 dark:text-neutral-300"
                      }`}
                    >
                      {item.priority}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-[#FAFAFA]">
                      {item.title}
                    </span>
                    {item.amountInr !== null && (
                      <span className="shrink-0 text-xs font-semibold text-slate-900 dark:text-[#FDBA74]">
                        {formatFromInr(item.amountInr)}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-[#A3A3A3]">
                    {item.recommendedAction}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 5.6 Homepage Charts */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <FinancialBarChart
          title="Monthly Invoiced vs. Approved vs. Paid"
          data={(data?.charts.monthlyTrends || []).map((m) => ({
            name: m.month,
            invoicedInr: m.invoicedInr,
            approvedInr: m.approvedInr,
            paidInr: m.paidInr,
          }))}
          series={[
            { dataKey: "invoicedInr", name: "Invoiced", colorLight: "#94a3b8", colorDark: "#737373" },
            { dataKey: "approvedInr", name: "Approved", colorLight: "#2563eb", colorDark: "#F97316" },
            { dataKey: "paidInr", name: "Paid", colorLight: "#10b981", colorDark: "#10b981" },
          ]}
        />
        <SimplePieChart
          title="Paid vs. Outstanding Approved Payable"
          data={[
            {
              name: "Paid",
              value: fin?.totalPaidValueInr || 0,
              color: "#10b981",
            },
            {
              name: "Outstanding",
              value: fin?.totalOutstandingPayableInr || 0,
              color: "#f59e0b",
            },
          ]}
        />
      </section>

      {/* Recent Processing Activity */}
      <section className="app-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#383838] px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
            Recent Invoice Processing Activity
          </h2>
          <Link href="/invoice" className="app-link text-sm font-medium">
            View all invoices →
          </Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="app-subtle text-xs uppercase text-slate-500 dark:text-[#A3A3A3]">
              <tr>
                <th className="px-5 py-3">Invoice</th>
                <th className="px-5 py-3">Vendor</th>
                <th className="px-5 py-3">PO</th>
                <th className="px-5 py-3">Amount ({currency})</th>
                <th className="px-5 py-3">Decision</th>
                <th className="px-5 py-3">Payment</th>
                <th className="px-5 py-3 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
              {!loading && (!data?.recentActivity || data.recentActivity.length === 0) && (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-slate-500 dark:text-[#A3A3A3]">
                    No invoices processed yet. Upload invoices or click{" "}
                    <span className="font-semibold">Load Demo Data</span> above.
                  </td>
                </tr>
              )}
              {(data?.recentActivity || []).map((inv) => {
                const origCurr = inv.originalCurrency || inv.currency || "INR";
                const showOrigSub = origCurr !== currency && inv.totalAmount !== null;
                return (
                  <tr key={inv._id} className="hover:bg-slate-50 dark:hover:bg-[#1f1f1f]">
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-[#FAFAFA]">
                      <div>{inv.invoiceNumber || inv.sourceFileName}</div>
                      <div className="text-xs text-slate-500 dark:text-[#A3A3A3]">
                        {inv.extractionEngine || "text"} · {inv.extractionStatus || "Extracted"}
                      </div>
                    </td>
                    <td className="px-5 py-3 text-slate-700 dark:text-[#FAFAFA]">
                      {inv.vendorName || <span className="text-slate-400">Missing</span>}
                    </td>
                    <td className="px-5 py-3 text-slate-700 dark:text-[#A3A3A3]">
                      {inv.matchedPoNumber || inv.poNumber || "None"}
                    </td>
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-[#FAFAFA]">
                      {inv.normalizedTotalAmount !== null
                        ? formatFromInr(inv.normalizedTotalAmount)
                        : formatMoney(inv.totalAmount, origCurr)}
                      {showOrigSub && (
                        <div className="text-[11px] text-slate-500 dark:text-[#A3A3A3]">
                          Orig: {formatMoney(inv.totalAmount, origCurr)}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <StatusBadge status={inv.decision} />
                    </td>
                    <td className="px-5 py-3">
                      {inv.decision === "APPROVED" ? (
                        <StatusBadge status={inv.paymentStatus || "Unpaid"} />
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <Link href={`/invoice/${inv._id}`} className="app-link text-sm font-medium">
                        Inspect
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Downloadable Synthetic Sample Pack */}
      <section className="app-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
              Downloadable Synthetic Sample Documents
            </h2>
            <p className="text-xs text-slate-500 dark:text-[#A3A3A3]">
              Synthetic test pack covering printed, handwritten, blurry/low-contrast, rotated, scanned duplicate, and multi-currency USD invoices.
            </p>
          </div>
          <span className="app-subtle rounded border px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
            Synthetic Samples
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {SAMPLE_FILES.map((s) => (
            <a
              key={s.name}
              href={`/samples/${s.name}`}
              download
              className="flex items-center justify-between rounded-md border border-slate-200 dark:border-[#383838] px-3.5 py-2.5 text-sm hover:border-blue-400 dark:hover:border-[#F97316]"
            >
              <div className="min-w-0 pr-2">
                <div className="truncate font-medium text-slate-800 dark:text-[#FAFAFA]">
                  {s.label}
                </div>
                <div className="truncate text-xs text-slate-500 dark:text-[#A3A3A3]">
                  {s.name}
                </div>
              </div>
              <span className="app-subtle shrink-0 rounded border px-2 py-0.5 text-xs font-medium text-slate-700 dark:text-[#FDBA74]">
                {s.tag}
              </span>
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}
