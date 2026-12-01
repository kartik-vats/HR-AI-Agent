"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { StatusBadge } from "../components/StatusBadge";
import { useCurrency } from "../components/CurrencyProvider";
import { formatMoney } from "../lib/money";

interface InvoiceRow {
  _id: string;
  invoiceNumber: string | null;
  poNumber: string | null;
  matchedPoNumber: string | null;
  vendorName: string | null;
  invoiceDate: string | null;
  totalAmount: number | null;
  currency: string | null;
  originalCurrency?: string | null;
  normalizedTotalAmount?: number | null;
  decision: string;
  extractionStatus?: string;
  extractionEngine?: string | null;
  paymentStatus?: string;
  decisionExplanation: string;
  sourceFileName: string;
  ocrApplied: boolean;
  isSyntheticDemo?: boolean;
  createdAt: string;
}

export default function InvoicesPage() {
  const { currency: displayCurrency, formatFromInr, formatAny } = useCurrency();
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [decisionFilter, setDecisionFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [processing, setProcessing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInvoices = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const params = new URLSearchParams();
        if (decisionFilter !== "all") params.set("decision", decisionFilter);
        if (search.trim()) params.set("search", search.trim());
        const res = await fetch(`/api/invoice?${params.toString()}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Failed to load invoices");
        if (active) setInvoices(data.invoices || []);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load invoices");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [decisionFilter, search, refreshKey]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setSelectedFiles((prev) => [...prev, ...files]);
    e.target.value = "";
  };

  const handleProcessInvoices = async () => {
    if (selectedFiles.length === 0) return;
    setProcessing(true);
    setMessage(null);
    setError(null);

    try {
      const formData = new FormData();
      for (const file of selectedFiles) {
        formData.append("files", file);
      }

      const res = await fetch("/api/invoice/process", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        const firstErr = data.results?.find((r: { error?: string }) => r.error)?.error;
        throw new Error(firstErr || data.error || "Failed to process invoices");
      }

      const failed = (data.results || []).filter((r: { success: boolean }) => !r.success);
      setMessage(
        `Processed ${data.processedCount} of ${data.totalFiles} invoice(s).` +
          (failed.length > 0
            ? ` Errors: ${failed.map((f: { fileName: string; error?: string }) => `${f.fileName} (${f.error})`).join("; ")}`
            : "")
      );
      setSelectedFiles([]);
      loadInvoices();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Processing failed");
    } finally {
      setProcessing(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/invoice/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Delete failed");
      loadInvoices();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-[#FAFAFA]">
          Invoice Processing
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#A3A3A3]">
          Upload printed, handwritten, scanned PDF, DOCX, or image invoices. Machine-readable docs use Groq text; scanned docs &amp; images route through Gemini → Qwen Vision → Tesseract.
        </p>
      </div>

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

      {/* Upload & Process Card */}
      <section className="app-card p-6">
        <div className="app-subtle rounded-lg border-2 border-dashed p-6 text-center">
          <p className="text-sm font-medium">
            Select One or Multiple Vendor Invoices
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-[#A3A3A3]">
            Supports PDF (native, scanned, or mixed), DOCX, TXT, PNG, JPG, JPEG
          </p>
          <label className="app-card mt-4 inline-block cursor-pointer px-4 py-2 text-sm font-medium hover:border-blue-400 dark:hover:border-[#F97316]">
            Choose Invoice Files
            <input
              type="file"
              multiple
              accept=".pdf,.docx,.txt,.png,.jpg,.jpeg"
              disabled={processing}
              onChange={handleFileSelect}
              className="hidden"
            />
          </label>
        </div>

        {selectedFiles.length > 0 && (
          <div className="mt-4 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold uppercase text-slate-500 dark:text-[#A3A3A3]">
              <span>Queued Files ({selectedFiles.length})</span>
              <button
                onClick={() => setSelectedFiles([])}
                disabled={processing}
                className="text-rose-600 dark:text-rose-400 hover:underline"
              >
                Clear All
              </button>
            </div>
            {selectedFiles.map((file, idx) => (
              <div
                key={`${file.name}-${idx}`}
                className="app-subtle flex items-center justify-between rounded-md border px-3 py-2 text-sm"
              >
                <span className="truncate font-medium">
                  {file.name}{" "}
                  <span className="text-xs font-normal text-slate-500 dark:text-[#A3A3A3]">
                    ({(file.size / 1024).toFixed(1)} KB)
                  </span>
                </span>
                <button
                  onClick={() =>
                    setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))
                  }
                  disabled={processing}
                  className="text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline"
                >
                  Remove
                </button>
              </div>
            ))}
            <div className="pt-2">
              <button
                onClick={handleProcessInvoices}
                disabled={processing}
                className="app-btn-primary w-full rounded-md px-4 py-2.5 text-sm font-semibold disabled:opacity-50"
              >
                {processing
                  ? "Running Extraction, FX Normalization, PO Matching & Validation..."
                  : `Process ${selectedFiles.length} Invoice(s)`}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search invoice #, vendor, PO, or filename..."
            className="app-input w-72 px-3 py-2 text-sm"
          />
          <select
            value={decisionFilter}
            onChange={(e) => setDecisionFilter(e.target.value)}
            className="app-input px-3 py-2 text-sm"
          >
            <option value="all">All Decisions</option>
            <option value="APPROVED">Approved</option>
            <option value="NEEDS_REVIEW">Needs Review</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>
        <span className="text-sm text-slate-500 dark:text-[#A3A3A3]">{invoices.length} invoices</span>
      </div>

      {/* Invoices Table */}
      <div className="app-card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="app-subtle text-xs uppercase text-slate-500 dark:text-[#A3A3A3]">
            <tr>
              <th className="px-5 py-3">Invoice #</th>
              <th className="px-5 py-3">Vendor</th>
              <th className="px-5 py-3">Matched PO</th>
              <th className="px-5 py-3">Amount ({displayCurrency})</th>
              <th className="px-5 py-3">Decision</th>
              <th className="px-5 py-3">Payment</th>
              <th className="px-5 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
            {!loading && invoices.length === 0 && (
              <tr>
                <td colSpan={7} className="px-5 py-8 text-center text-slate-500 dark:text-[#A3A3A3]">
                  No processed invoices match your filter.
                </td>
              </tr>
            )}
            {invoices.map((inv) => {
              const origCurr = inv.originalCurrency || inv.currency || "INR";
              const showOrig = origCurr !== displayCurrency && inv.totalAmount !== null;
              return (
                <tr key={inv._id} className="hover:bg-slate-50 dark:hover:bg-[#1f1f1f]">
                  <td className="px-5 py-3 font-medium">
                    <Link href={`/invoice/${inv._id}`} className="app-link">
                      {inv.invoiceNumber || "Missing #"}
                    </Link>
                    <div className="text-xs font-normal text-slate-500 dark:text-[#A3A3A3]">
                      {inv.sourceFileName}
                      {inv.extractionEngine ? ` · ${inv.extractionEngine}` : ""}
                      {inv.ocrApplied ? " · OCR" : ""}
                    </div>
                  </td>
                  <td className="px-5 py-3">
                    {inv.vendorName || <span className="text-slate-400">Missing</span>}
                  </td>
                  <td className="px-5 py-3">
                    {inv.matchedPoNumber ? (
                      <span className="font-mono text-xs font-semibold">
                        {inv.matchedPoNumber}
                      </span>
                    ) : inv.poNumber ? (
                      <span className="font-mono text-xs text-amber-600 dark:text-[#FDBA74]">
                        {inv.poNumber} (unmatched)
                      </span>
                    ) : (
                      <span className="text-slate-400">None</span>
                    )}
                  </td>
                  <td className="px-5 py-3 font-medium">
                    {inv.normalizedTotalAmount !== null && inv.normalizedTotalAmount !== undefined
                      ? formatFromInr(inv.normalizedTotalAmount)
                      : formatAny(inv.totalAmount, origCurr)}
                    {showOrig && (
                      <div className="text-[11px] text-slate-500 dark:text-[#A3A3A3]">
                        Orig: {formatMoney(inv.totalAmount, origCurr)}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3 space-y-1">
                    <div>
                      <StatusBadge status={inv.decision} />
                    </div>
                    {inv.extractionStatus && inv.extractionStatus !== "Extracted Successfully" && (
                      <div>
                        <StatusBadge status={inv.extractionStatus} />
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    {inv.decision === "APPROVED" ? (
                      <StatusBadge status={inv.paymentStatus || "Unpaid"} />
                    ) : (
                      <span className="text-xs text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                    <Link
                      href={`/invoice/${inv._id}`}
                      className="app-card px-2.5 py-1.5 text-xs font-medium"
                    >
                      Inspect
                    </Link>
                    <button
                      onClick={() => handleDelete(inv._id)}
                      className="rounded-md border border-rose-200 dark:border-rose-800 px-2.5 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
