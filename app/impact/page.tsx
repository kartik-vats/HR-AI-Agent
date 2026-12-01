"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useCurrency } from "../components/CurrencyProvider";
import { FinancialBarChart, SimplePieChart } from "../components/Charts";
import { StatusBadge } from "../components/StatusBadge";

interface ImpactResponse {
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
  riskAndPrevention: {
    potentialOverpaymentsFlaggedInr: number;
    duplicateInvoiceValueDetectedInr: number;
    overInvoicingAmountDetectedInr: number;
    priceAndCalcDiscrepanciesInr: number;
    unapprovedVendorInvoiceValueInr: number;
    currencyDiscrepancyExposureInr: number;
    otherReviewExposureInr: number;
    totalFinancialExposureInr: number;
    confirmedFinancialSavingsInr: number;
  };
  operationalEfficiency: {
    totalInvoicesProcessed: number;
    approvedCount: number;
    autoApprovedCount: number;
    needsReviewCount: number;
    rejectedCount: number;
    automaticApprovalRate: number;
    manualReviewRate: number;
    rejectionRate: number;
    avgProcessingDurationMs: number | null;
    extractionMethodCounts: {
      textGroq: number;
      gemini: number;
      qwenVision: number;
      tesseract: number;
      hybridPdf: number;
    };
    technicalFallbackCount: number;
    humanCorrectionCount: number;
    duplicateDetectedCount: number;
    resolvedDiscrepanciesCount: number;
    failedExtractionCount: number;
  };
  paymentAging: Array<{
    key: string;
    label: string;
    count: number;
    amountInr: number;
    invoiceIds: string[];
  }>;
  vendorInsights: Array<{
    vendorName: string;
    vendorId: string | null;
    approvedStatus: boolean | null;
    totalPOs: number;
    totalInvoices: number;
    approvedValueInr: number;
    paidValueInr: number;
    outstandingValueInr: number;
    overdueValueInr: number;
    remainingPOValueInr: number;
    rejectedCount: number;
    needsReviewCount: number;
    discrepancyCount: number;
    potentialOverInvoicingInr: number;
    exposureInr: number;
  }>;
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
    discrepancyReasons: Array<{ reason: string; count: number; amountInr: number }>;
    extractionMethods: Array<{ name: string; count: number }>;
  };
  availableVendors: string[];
}

export default function BusinessImpactPage() {
  const { formatFromInr, currency } = useCurrency();
  const [data, setData] = useState<ImpactResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters (Section 6.8)
  const [range, setRange] = useState("all");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [vendor, setVendor] = useState("all");
  const [poStatus, setPoStatus] = useState("all");
  const [invoiceStatus, setInvoiceStatus] = useState("all");
  const [paymentStatus, setPaymentStatus] = useState("all");
  const [extractionMethod, setExtractionMethod] = useState("all");
  const [discrepancyCategory, setDiscrepancyCategory] = useState("all");

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const params = new URLSearchParams();
        params.set("range", range);
        if (range === "custom") {
          if (startDate) params.set("startDate", startDate);
          if (endDate) params.set("endDate", endDate);
        }
        if (vendor !== "all") params.set("vendor", vendor);
        if (poStatus !== "all") params.set("poStatus", poStatus);
        if (invoiceStatus !== "all") params.set("invoiceStatus", invoiceStatus);
        if (paymentStatus !== "all") params.set("paymentStatus", paymentStatus);
        if (extractionMethod !== "all") params.set("extractionMethod", extractionMethod);
        if (discrepancyCategory !== "all")
          params.set("discrepancyCategory", discrepancyCategory);

        const res = await fetch(`/api/analytics?${params.toString()}`, {
          cache: "no-store",
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || "Failed to load Business Impact analytics");
        }
        if (active) setData(json);
      } catch (err) {
        if (active)
          setError(err instanceof Error ? err.message : "Failed to load analytics");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [
    range,
    startDate,
    endDate,
    vendor,
    poStatus,
    invoiceStatus,
    paymentStatus,
    extractionMethod,
    discrepancyCategory,
  ]);

  const fin = data?.financialOverview;
  const risk = data?.riskAndPrevention;
  const ops = data?.operationalEfficiency;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-[#FAFAFA]">
          Business Impact &amp; Financial Insights
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#A3A3A3]">
          Financial risk prevention, payment aging, operational efficiency, and vendor reliability in{" "}
          <span className="font-semibold text-slate-900 dark:text-[#FDBA74]">{currency}</span>.
        </p>
      </div>

      {/* Filters Panel */}
      <section className="app-card p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
              Date Range
            </label>
            <select
              value={range}
              onChange={(e) => setRange(e.target.value)}
              className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Time</option>
              <option value="this_month">This Month</option>
              <option value="last_month">Last Month</option>
              <option value="this_quarter">This Quarter</option>
              <option value="this_fy">This Financial Year</option>
              <option value="custom">Custom Range</option>
            </select>
          </div>

          {range === "custom" && (
            <>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
                  Start Date
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
                  End Date
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
              Vendor
            </label>
            <select
              value={vendor}
              onChange={(e) => setVendor(e.target.value)}
              className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Vendors</option>
              {(data?.availableVendors || []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
              PO Status
            </label>
            <select
              value={poStatus}
              onChange={(e) => setPoStatus(e.target.value)}
              className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
            >
              <option value="all">All POs</option>
              <option value="Open">Open</option>
              <option value="Partially Invoiced">Partially Invoiced</option>
              <option value="Fully Invoiced">Fully Invoiced</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
              Invoice Decision
            </label>
            <select
              value={invoiceStatus}
              onChange={(e) => setInvoiceStatus(e.target.value)}
              className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Decisions</option>
              <option value="APPROVED">Approved</option>
              <option value="NEEDS_REVIEW">Needs Review</option>
              <option value="REJECTED">Rejected</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
              Payment Status
            </label>
            <select
              value={paymentStatus}
              onChange={(e) => setPaymentStatus(e.target.value)}
              className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Payments</option>
              <option value="Unpaid">Unpaid</option>
              <option value="Partially Paid">Partially Paid</option>
              <option value="Paid">Paid</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
              Extraction Engine
            </label>
            <select
              value={extractionMethod}
              onChange={(e) => setExtractionMethod(e.target.value)}
              className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Engines</option>
              <option value="text_groq">Text + Groq</option>
              <option value="gemini">Gemini Vision</option>
              <option value="qwen_vision">Qwen Vision</option>
              <option value="tesseract">Tesseract OCR</option>
              <option value="hybrid_pdf">Hybrid PDF</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-[#A3A3A3]">
              Discrepancy Type
            </label>
            <select
              value={discrepancyCategory}
              onChange={(e) => setDiscrepancyCategory(e.target.value)}
              className="app-input mt-1 w-full px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Categories</option>
              <option value="cumulativeInvoicedAmount">Over-Invoicing</option>
              <option value="invoiceNumber">Duplicate Invoice</option>
              <option value="unitPrice">Unit Price</option>
              <option value="totalAmount">Total Amount</option>
              <option value="quantity">Quantity</option>
              <option value="currency">Currency</option>
              <option value="poNumber">Missing/Invalid PO</option>
            </select>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-md border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-800 dark:text-rose-200">
          {error}
        </div>
      )}

      {/* 6.1 Detailed Financial Overview */}
      <section className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {[
          { label: "Total PO Value", val: fin?.totalPOValueInr, href: "/po" },
          { label: "Remaining Uninvoiced PO", val: fin?.remainingUninvoicedPOValueInr, href: "/po" },
          { label: "Total Invoices Processed", val: fin?.totalInvoicedValueInr, href: "/invoice" },
          { label: "Verified Approved Value", val: fin?.totalApprovedValueInr, href: "/invoice?decision=APPROVED" },
          { label: "Total Paid", val: fin?.totalPaidValueInr, href: "/invoice?decision=APPROVED" },
          { label: "Unpaid Approved", val: fin?.totalOutstandingPayableInr, href: "/invoice?decision=APPROVED" },
          { label: "Overdue Unpaid", val: fin?.totalOverduePayableInr, href: "/invoice?decision=APPROVED" },
          { label: "Pending Verification", val: fin?.amountPendingApprovalInr, href: "/invoice?decision=NEEDS_REVIEW" },
          { label: "Rejected Value", val: fin?.totalRejectedValueInr, href: "/invoice?decision=REJECTED" },
          { label: "Potential Financial Exposure", val: fin?.totalPotentialExposureInr, href: "/invoice?decision=NEEDS_REVIEW" },
        ].map((card) => (
          <Link
            key={card.label}
            href={card.href}
            className="app-card p-4 hover:border-blue-400 dark:hover:border-[#F97316]"
          >
            <p className="text-[11px] font-medium uppercase text-slate-500 dark:text-[#A3A3A3]">
              {card.label}
            </p>
            <p className="mt-1.5 text-lg font-bold text-slate-900 dark:text-[#FAFAFA]">
              {loading ? "—" : formatFromInr(card.val)}
            </p>
          </Link>
        ))}
      </section>

      {/* 6.4 Risk & Cost Prevention + 6.5 Operational Efficiency */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="app-card p-5">
          <h2 className="mb-1 text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
            Financial Risk &amp; Cost Prevention
          </h2>
          <p className="mb-4 text-xs text-slate-500 dark:text-[#A3A3A3]">
            Mutually exclusive categories prevent double-counting. Excess over-invoicing measures only the over-billed delta.
          </p>
          <div className="space-y-2.5 text-sm">
            <div className="flex justify-between rounded-md app-subtle border px-3.5 py-2">
              <span className="text-slate-600 dark:text-[#A3A3A3]">
                Duplicate Invoice Value Blocked / Flagged
              </span>
              <span className="font-semibold text-slate-900 dark:text-[#FAFAFA]">
                {formatFromInr(risk?.duplicateInvoiceValueDetectedInr)}
              </span>
            </div>
            <div className="flex justify-between rounded-md app-subtle border px-3.5 py-2">
              <span className="text-slate-600 dark:text-[#A3A3A3]">
                Over-Invoicing Excess Above PO Limits
              </span>
              <span className="font-semibold text-slate-900 dark:text-[#FAFAFA]">
                {formatFromInr(risk?.overInvoicingAmountDetectedInr)}
              </span>
            </div>
            <div className="flex justify-between rounded-md app-subtle border px-3.5 py-2">
              <span className="text-slate-600 dark:text-[#A3A3A3]">
                Price / Calculation Discrepancy Exposure
              </span>
              <span className="font-semibold text-slate-900 dark:text-[#FAFAFA]">
                {formatFromInr(risk?.priceAndCalcDiscrepanciesInr)}
              </span>
            </div>
            <div className="flex justify-between rounded-md app-subtle border px-3.5 py-2">
              <span className="text-slate-600 dark:text-[#A3A3A3]">
                Unapproved Vendor Invoice Value
              </span>
              <span className="font-semibold text-slate-900 dark:text-[#FAFAFA]">
                {formatFromInr(risk?.unapprovedVendorInvoiceValueInr)}
              </span>
            </div>
            <div className="flex justify-between rounded-md app-subtle border px-3.5 py-2">
              <span className="text-slate-600 dark:text-[#A3A3A3]">
                Currency / Other Review Exposure
              </span>
              <span className="font-semibold text-slate-900 dark:text-[#FAFAFA]">
                {formatFromInr(
                  (risk?.currencyDiscrepancyExposureInr || 0) +
                    (risk?.otherReviewExposureInr || 0)
                )}
              </span>
            </div>
            <div className="flex justify-between rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2.5">
              <span className="font-medium text-emerald-900 dark:text-emerald-300">
                Confirmed Savings (Rejected Duplicates &amp; Over-Billing)
              </span>
              <span className="font-bold text-emerald-700 dark:text-emerald-300">
                {formatFromInr(risk?.confirmedFinancialSavingsInr)}
              </span>
            </div>
          </div>
        </div>

        <div className="app-card p-5">
          <h2 className="mb-1 text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
            Operational Efficiency
          </h2>
          <p className="mb-4 text-xs text-slate-500 dark:text-[#A3A3A3]">
            Calculated strictly from recorded extraction runs and validation outcomes.
          </p>
          <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <div className="app-subtle rounded-md border p-3">
              <div className="text-xs text-slate-500 dark:text-[#A3A3A3]">Total Processed</div>
              <div className="mt-1 text-lg font-bold">{ops?.totalInvoicesProcessed ?? 0}</div>
            </div>
            <div className="app-subtle rounded-md border p-3">
              <div className="text-xs text-slate-500 dark:text-[#A3A3A3]">Auto-Approval Rate</div>
              <div className="mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400">
                {ops?.automaticApprovalRate ?? 0}%
              </div>
            </div>
            <div className="app-subtle rounded-md border p-3">
              <div className="text-xs text-slate-500 dark:text-[#A3A3A3]">Manual Review Rate</div>
              <div className="mt-1 text-lg font-bold text-amber-600 dark:text-amber-400">
                {ops?.manualReviewRate ?? 0}%
              </div>
            </div>
            <div className="app-subtle rounded-md border p-3">
              <div className="text-xs text-slate-500 dark:text-[#A3A3A3]">Rejection Rate</div>
              <div className="mt-1 text-lg font-bold text-rose-600 dark:text-rose-400">
                {ops?.rejectionRate ?? 0}%
              </div>
            </div>
            <div className="app-subtle rounded-md border p-3">
              <div className="text-xs text-slate-500 dark:text-[#A3A3A3]">Avg Processing Time</div>
              <div className="mt-1 text-lg font-bold">
                {ops?.avgProcessingDurationMs !== null && ops?.avgProcessingDurationMs !== undefined
                  ? `${(ops.avgProcessingDurationMs / 1000).toFixed(2)}s`
                  : "N/A"}
              </div>
            </div>
            <div className="app-subtle rounded-md border p-3">
              <div className="text-xs text-slate-500 dark:text-[#A3A3A3]">Human Corrections</div>
              <div className="mt-1 text-lg font-bold">{ops?.humanCorrectionCount ?? 0}</div>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-[#A3A3A3]">
            <div>Text + Groq: {ops?.extractionMethodCounts.textGroq ?? 0}</div>
            <div>Gemini Vision: {ops?.extractionMethodCounts.gemini ?? 0}</div>
            <div>Qwen Vision: {ops?.extractionMethodCounts.qwenVision ?? 0}</div>
            <div>Tesseract OCR: {ops?.extractionMethodCounts.tesseract ?? 0}</div>
            <div>Technical Fallbacks: {ops?.technicalFallbackCount ?? 0}</div>
            <div>Failed Extractions: {ops?.failedExtractionCount ?? 0}</div>
          </div>
        </div>
      </section>

      {/* 6.3 Payment Aging Analysis */}
      <section className="app-card overflow-hidden">
        <div className="border-b border-slate-200 dark:border-[#383838] px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
            Payment Aging Analysis (Outstanding Approved Balances)
          </h2>
          <p className="text-xs text-slate-500 dark:text-[#A3A3A3]">
            Invoices missing a due date are separated under &quot;Due Date Unavailable&quot; rather than classified as overdue.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="app-subtle text-xs uppercase text-slate-500 dark:text-[#A3A3A3]">
              <tr>
                <th className="px-5 py-3">Aging Bucket</th>
                <th className="px-5 py-3">Invoices</th>
                <th className="px-5 py-3">Outstanding Amount ({currency})</th>
                <th className="px-5 py-3">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
              {(data?.paymentAging || []).map((b) => (
                <tr key={b.key}>
                  <td className="px-5 py-3 font-medium text-slate-900 dark:text-[#FAFAFA]">
                    {b.label}
                  </td>
                  <td className="px-5 py-3">{b.count}</td>
                  <td className="px-5 py-3 font-semibold">{formatFromInr(b.amountInr)}</td>
                  <td className="px-5 py-3 text-xs">
                    {b.invoiceIds.length > 0 ? (
                      <Link
                        href={`/invoice/${b.invoiceIds[0]}`}
                        className="app-link font-medium"
                      >
                        View invoice →
                      </Link>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 6.7 Charts */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <FinancialBarChart
          title="Invoice Value by Decision Status"
          data={(data?.charts.decisionBreakdown || []).map((d) => ({
            name: d.name,
            valueInr: d.valueInr,
          }))}
          series={[
            {
              dataKey: "valueInr",
              name: "Value",
              colorLight: "#2563eb",
              colorDark: "#F97316",
            },
          ]}
        />
        <FinancialBarChart
          title="Vendor-Wise Outstanding & Exposure"
          data={(data?.vendorInsights || []).slice(0, 6).map((v) => ({
            name: v.vendorName.slice(0, 18),
            outstandingValueInr: v.outstandingValueInr,
            exposureInr: v.exposureInr,
          }))}
          series={[
            {
              dataKey: "outstandingValueInr",
              name: "Outstanding Payable",
              colorLight: "#2563eb",
              colorDark: "#FDBA74",
            },
            {
              dataKey: "exposureInr",
              name: "Flagged Exposure",
              colorLight: "#e11d48",
              colorDark: "#F97316",
            },
          ]}
        />
        <SimplePieChart
          title="Document Extraction Method Distribution"
          isMonetary={false}
          data={(data?.charts.extractionMethods || []).map((m, idx) => ({
            name: m.name,
            value: m.count,
            color: ["#2563eb", "#F97316", "#10b981", "#f59e0b", "#6366f1"][idx % 5],
          }))}
        />
        <SimplePieChart
          title="Paid vs. Unpaid Approved Invoice Value"
          isMonetary={true}
          data={[
            { name: "Paid", value: fin?.totalPaidValueInr || 0, color: "#10b981" },
            { name: "Unpaid", value: fin?.totalOutstandingPayableInr || 0, color: "#f59e0b" },
          ]}
        />
      </section>

      {/* 6.6 Vendor Insights */}
      <section className="app-card overflow-hidden">
        <div className="border-b border-slate-200 dark:border-[#383838] px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
            Vendor Financial &amp; Discrepancy Breakdown
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="app-subtle text-xs uppercase text-slate-500 dark:text-[#A3A3A3]">
              <tr>
                <th className="px-4 py-3">Vendor</th>
                <th className="px-4 py-3">POs / Inv</th>
                <th className="px-4 py-3">Approved Value</th>
                <th className="px-4 py-3">Paid / Outstanding</th>
                <th className="px-4 py-3">Overdue</th>
                <th className="px-4 py-3">Remaining PO</th>
                <th className="px-4 py-3">Review / Reject</th>
                <th className="px-4 py-3">Discrepancies</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
              {!loading && (!data?.vendorInsights || data.vendorInsights.length === 0) && (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-slate-500 dark:text-[#A3A3A3]">
                    No vendor data matches current filters.
                  </td>
                </tr>
              )}
              {(data?.vendorInsights || []).map((v) => (
                <tr key={v.vendorName} className="hover:bg-slate-50 dark:hover:bg-[#1f1f1f]">
                  <td className="px-4 py-3 font-medium text-slate-900 dark:text-[#FAFAFA]">
                    <div>{v.vendorName}</div>
                    <div className="mt-0.5">
                      {v.approvedStatus === true ? (
                        <StatusBadge status="Approved" />
                      ) : v.approvedStatus === false ? (
                        <StatusBadge status="Unapproved" />
                      ) : (
                        <span className="text-[11px] text-amber-600 dark:text-[#FDBA74]">
                          Unregistered
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {v.totalPOs} PO / {v.totalInvoices} Inv
                  </td>
                  <td className="px-4 py-3 font-medium">{formatFromInr(v.approvedValueInr)}</td>
                  <td className="px-4 py-3 text-xs">
                    <div>Paid: {formatFromInr(v.paidValueInr)}</div>
                    <div className="text-amber-700 dark:text-[#FDBA74]">
                      Due: {formatFromInr(v.outstandingValueInr)}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-rose-700 dark:text-rose-400 font-medium">
                    {formatFromInr(v.overdueValueInr)}
                  </td>
                  <td className="px-4 py-3">{formatFromInr(v.remainingPOValueInr)}</td>
                  <td className="px-4 py-3 text-xs">
                    {v.needsReviewCount} review · {v.rejectedCount} rejected
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`font-semibold ${
                        v.discrepancyCount > 0
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-emerald-600 dark:text-emerald-400"
                      }`}
                    >
                      {v.discrepancyCount}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
