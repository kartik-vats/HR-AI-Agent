"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { StatusBadge } from "../components/StatusBadge";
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
  decision: string;
  decisionExplanation: string;
  sourceFileName: string;
  ocrApplied: boolean;
  isSyntheticDemo?: boolean;
  createdAt: string;
}

export default function InvoicesPage() {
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
      await loadInvoices();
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
      await loadInvoices();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Invoice Processing
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Upload one or multiple vendor invoices simultaneously (machine-readable PDF, scanned PDF, DOCX, PNG, JPG, JPEG).
        </p>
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

      {/* Upload & Process Card */}
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-6 text-center">
          <p className="text-sm font-medium text-slate-800">
            Select Vendor Invoices to Extract, Match, and Validate
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Supports PDF (native &amp; scanned OCR), DOCX, PNG, JPG, JPEG
          </p>
          <label className="mt-4 inline-block cursor-pointer rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">
            Choose Invoice Files
            <input
              type="file"
              multiple
              accept=".pdf,.docx,.png,.jpg,.jpeg"
              disabled={processing}
              onChange={handleFileSelect}
              className="hidden"
            />
          </label>
        </div>

        {selectedFiles.length > 0 && (
          <div className="mt-4 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold uppercase text-slate-500">
              <span>Queued Files ({selectedFiles.length})</span>
              <button
                onClick={() => setSelectedFiles([])}
                disabled={processing}
                className="text-rose-600 hover:underline"
              >
                Clear All
              </button>
            </div>
            {selectedFiles.map((file, idx) => (
              <div
                key={`${file.name}-${idx}`}
                className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
              >
                <span className="truncate font-medium text-slate-800">
                  {file.name}{" "}
                  <span className="text-xs font-normal text-slate-500">
                    ({(file.size / 1024).toFixed(1)} KB)
                  </span>
                </span>
                <button
                  onClick={() =>
                    setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))
                  }
                  disabled={processing}
                  className="text-xs font-medium text-rose-600 hover:underline"
                >
                  Remove
                </button>
              </div>
            ))}
            <div className="pt-2">
              <button
                onClick={handleProcessInvoices}
                disabled={processing}
                className="w-full rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {processing
                  ? "Running Text Extraction / OCR, Groq AI, PO Matching & Validation..."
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
            className="w-72 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
          <select
            value={decisionFilter}
            onChange={(e) => setDecisionFilter(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="all">All Decisions</option>
            <option value="APPROVED">Approved</option>
            <option value="NEEDS_REVIEW">Needs Review</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>
        <span className="text-sm text-slate-500">{invoices.length} invoices</span>
      </div>

      {/* Invoices Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-5 py-3">Invoice #</th>
              <th className="px-5 py-3">Vendor</th>
              <th className="px-5 py-3">Matched PO</th>
              <th className="px-5 py-3">Total Amount</th>
              <th className="px-5 py-3">Decision</th>
              <th className="px-5 py-3">Explanation</th>
              <th className="px-5 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {!loading && invoices.length === 0 && (
              <tr>
                <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                  No processed invoices match your filter.
                </td>
              </tr>
            )}
            {invoices.map((inv) => (
              <tr key={inv._id} className="hover:bg-slate-50">
                <td className="px-5 py-3 font-medium text-slate-900">
                  <Link href={`/invoice/${inv._id}`} className="text-blue-600 hover:underline">
                    {inv.invoiceNumber || "Missing #"}
                  </Link>
                  <div className="text-xs font-normal text-slate-500">
                    {inv.sourceFileName}
                    {inv.ocrApplied ? " · OCR" : ""}
                    {inv.isSyntheticDemo ? " · Synthetic" : ""}
                  </div>
                </td>
                <td className="px-5 py-3 text-slate-700">
                  {inv.vendorName || <span className="text-slate-400">Missing</span>}
                </td>
                <td className="px-5 py-3 text-slate-700">
                  {inv.matchedPoNumber ? (
                    <span className="font-mono text-xs font-semibold text-slate-800">
                      {inv.matchedPoNumber}
                    </span>
                  ) : inv.poNumber ? (
                    <span className="font-mono text-xs text-amber-700">
                      {inv.poNumber} (unmatched)
                    </span>
                  ) : (
                    <span className="text-slate-400">None</span>
                  )}
                </td>
                <td className="px-5 py-3 font-medium text-slate-900">
                  {formatMoney(inv.totalAmount, inv.currency)}
                </td>
                <td className="px-5 py-3">
                  <StatusBadge status={inv.decision} />
                </td>
                <td className="max-w-xs truncate px-5 py-3 text-xs text-slate-600">
                  {inv.decisionExplanation}
                </td>
                <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                  <Link
                    href={`/invoice/${inv._id}`}
                    className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    Inspect
                  </Link>
                  <button
                    onClick={() => handleDelete(inv._id)}
                    className="rounded-md border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
