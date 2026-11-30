"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { StatusBadge } from "./components/StatusBadge";
import { formatMoney } from "./lib/money";

interface DashboardSummary {
  totalInvoices: number;
  approvedInvoices: number;
  rejectedInvoices: number;
  needsReviewInvoices: number;
  totalApprovedValue: number;
  approvedByCurrency: Record<string, number>;
  totalPOs: number;
  openPOs: number;
  partiallyInvoicedPOs: number;
  fullyInvoicedPOs: number;
  totalVendors: number;
  approvedVendors: number;
}

interface RecentActivityItem {
  _id: string;
  invoiceNumber: string | null;
  vendorName: string | null;
  matchedPoNumber: string | null;
  poNumber: string | null;
  totalAmount: number | null;
  currency: string | null;
  decision: string;
  decisionExplanation: string;
  sourceFileName: string;
  ocrApplied: boolean;
  updatedAt: string;
}

const SAMPLE_FILES = [
  {
    name: "PO-2026-101_Apex_Industrial.pdf",
    label: "Purchase Order PO-2026-101 (PDF, ₹100,000)",
    tag: "PO",
  },
  {
    name: "PO_Procurement_Batch.csv",
    label: "Procurement Batch Records (CSV)",
    tag: "CSV",
  },
  {
    name: "PO_Procurement_Batch.xlsx",
    label: "Procurement Batch Records (XLSX)",
    tag: "XLSX",
  },
  {
    name: "INV-101-A_Partial_40k.pdf",
    label: "Edge Case 1A: Partial Invoice ₹40,000 (PDF)",
    tag: "Approved",
  },
  {
    name: "INV-101-B_Partial_35k.docx",
    label: "Edge Case 1B: Partial Invoice ₹35,000 (DOCX)",
    tag: "Approved",
  },
  {
    name: "INV-101-C_OverInvoice_30k.pdf",
    label: "Edge Case 1C: Over-Invoicing ₹30,000 (PDF)",
    tag: "Rejected",
  },
  {
    name: "INV-202_Missing_PO_Ref.pdf",
    label: "Edge Case 2: Missing PO Reference (PDF)",
    tag: "Needs Review",
  },
  {
    name: "INV-101-A_Scanned_Duplicate.png",
    label: "Edge Case 3: Duplicate Scanned Copy (PNG OCR)",
    tag: "Rejected (OCR)",
  },
  {
    name: "INV-301_Tolerance_10100.pdf",
    label: "Edge Case 4A: Within 2% Tolerance ₹10,100 (PDF)",
    tag: "Approved",
  },
  {
    name: "INV-302_Discrepancy_11000.pdf",
    label: "Edge Case 4B: Exceeds Tolerance ₹11,000 (PDF)",
    tag: "Needs Review",
  },
];

export default function DashboardPage() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [activity, setActivity] = useState<RecentActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [demoLoading, setDemoLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reloadDashboard = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch("/api/dashboard", { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Failed to load dashboard");
        }
        if (!active) return;
        setSummary(data.summary);
        setActivity(data.recentActivity || []);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load dashboard");
        }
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
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to load demo data");
      }
      setMessage(data.message || "Synthetic demo procurement data loaded.");
      reloadDashboard();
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
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to reset demo data");
      }
      setMessage("Synthetic demo data cleared.");
      reloadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear demo data");
    } finally {
      setDemoLoading(false);
    }
  };

  const approvedCurrencyEntries = summary
    ? Object.entries(summary.approvedByCurrency || {})
    : [];

  return (
    <div className="space-y-8">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Accounts Payable Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            AI extraction with deterministic PO matching, validation rules, and explainable decisions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/invoice"
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Upload &amp; Process Invoices
          </Link>
          <Link
            href="/po"
            className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Manage POs
          </Link>
          <button
            onClick={handleLoadDemo}
            disabled={demoLoading}
            className="rounded-md border border-slate-300 bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {demoLoading ? "Working..." : "Load Synthetic Demo Data"}
          </button>
          <button
            onClick={handleResetDemo}
            disabled={demoLoading}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            Clear Demo
          </button>
        </div>
      </div>

      {message && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* KPI Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Total Invoices
          </p>
          <p className="mt-2 text-3xl font-bold text-slate-900">
            {loading ? "—" : summary?.totalInvoices ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {summary?.totalPOs ?? 0} POs &middot; {summary?.approvedVendors ?? 0}/
            {summary?.totalVendors ?? 0} approved vendors
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-emerald-700">
            Approved
          </p>
          <p className="mt-2 text-3xl font-bold text-emerald-700">
            {loading ? "—" : summary?.approvedInvoices ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500">Cleared &amp; deducted from PO</p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-amber-700">
            Needs Review
          </p>
          <p className="mt-2 text-3xl font-bold text-amber-700">
            {loading ? "—" : summary?.needsReviewInvoices ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500">Awaiting manual verification</p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-rose-700">
            Rejected
          </p>
          <p className="mt-2 text-3xl font-bold text-rose-700">
            {loading ? "—" : summary?.rejectedInvoices ?? 0}
          </p>
          <p className="mt-1 text-xs text-slate-500">Duplicates, unapproved, or over-limit</p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Total Approved Value
          </p>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {loading
              ? "—"
              : approvedCurrencyEntries.length > 0
                ? approvedCurrencyEntries
                    .map(([curr, val]) => formatMoney(val, curr))
                    .join(" + ")
                : formatMoney(0, "INR")}
          </p>
          <p className="mt-1 text-xs text-slate-500">Sum of approved invoices</p>
        </div>
      </section>

      {/* Recent Processing Activity */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Recent Processing Activity
          </h2>
          <Link href="/invoice" className="text-sm font-medium text-blue-600 hover:underline">
            View all invoices →
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Invoice</th>
                <th className="px-5 py-3">Vendor</th>
                <th className="px-5 py-3">PO Ref</th>
                <th className="px-5 py-3">Amount</th>
                <th className="px-5 py-3">Decision</th>
                <th className="px-5 py-3">Summary</th>
                <th className="px-5 py-3 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {!loading && activity.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                    No invoices processed yet. Upload invoices or click{" "}
                    <span className="font-medium text-slate-700">Load Synthetic Demo Data</span>{" "}
                    above to explore all 4 edge cases.
                  </td>
                </tr>
              )}
              {activity.map((item) => (
                <tr key={item._id} className="hover:bg-slate-50">
                  <td className="px-5 py-3 font-medium text-slate-900">
                    <div>{item.invoiceNumber || item.sourceFileName}</div>
                    <div className="text-xs text-slate-500">
                      {item.sourceFileName}
                      {item.ocrApplied ? " · OCR" : ""}
                    </div>
                  </td>
                  <td className="px-5 py-3 text-slate-700">
                    {item.vendorName || <span className="text-slate-400">Missing</span>}
                  </td>
                  <td className="px-5 py-3 text-slate-700">
                    {item.matchedPoNumber || item.poNumber || (
                      <span className="text-slate-400">None</span>
                    )}
                  </td>
                  <td className="px-5 py-3 font-medium text-slate-900">
                    {formatMoney(item.totalAmount, item.currency)}
                  </td>
                  <td className="px-5 py-3">
                    <StatusBadge status={item.decision} />
                  </td>
                  <td className="max-w-xs truncate px-5 py-3 text-xs text-slate-600">
                    {item.decisionExplanation}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <Link
                      href={`/invoice/${item._id}`}
                      className="text-sm font-medium text-blue-600 hover:underline"
                    >
                      Inspect
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Downloadable Synthetic Sample Documents */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Downloadable Synthetic Sample Documents
            </h2>
            <p className="text-xs text-slate-500">
              All sample files below contain synthetic test data for testing PO upload, OCR, and all 4 edge cases.
            </p>
          </div>
          <span className="rounded bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
            Synthetic Demo Pack
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {SAMPLE_FILES.map((sample) => (
            <a
              key={sample.name}
              href={`/samples/${sample.name}`}
              download
              className="flex items-center justify-between rounded-md border border-slate-200 px-3.5 py-2.5 text-sm hover:border-blue-400 hover:bg-blue-50/40"
            >
              <div className="min-w-0 pr-2">
                <div className="truncate font-medium text-slate-800">{sample.label}</div>
                <div className="truncate text-xs text-slate-500">{sample.name}</div>
              </div>
              <span className="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                {sample.tag}
              </span>
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}
