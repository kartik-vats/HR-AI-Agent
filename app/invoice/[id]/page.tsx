"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { StatusBadge } from "../../components/StatusBadge";
import { formatMoney } from "../../lib/money";

interface LineItem {
  itemId?: string | null;
  name: string;
  description?: string | null;
  quantity: number | null;
  unitPrice: number | null;
  taxRate?: number | null;
  taxAmount?: number | null;
  subtotal?: number | null;
  totalPrice?: number | null;
  isBundled?: boolean;
}

interface ValidationResult {
  ruleId: string;
  ruleName: string;
  status: string;
  message: string;
  expected?: string | number | null;
  actual?: string | number | null;
}

interface Discrepancy {
  field: string;
  itemName?: string | null;
  expected: string | number | null;
  actual: string | number | null;
  reason: string;
  severity: string;
}

interface TimelineStep {
  step: number;
  name: string;
  status: string;
  timestamp: string;
  detail: string;
}

interface CandidatePO {
  poId: string;
  poNumber: string;
  vendorName: string;
  totalAmount: number;
  remainingAmount: number;
  currency: string;
  score: number;
  matchReason: string;
}

interface MatchedPO {
  _id: string;
  poNumber: string;
  vendorId?: string | null;
  vendorName: string;
  poDate?: string | null;
  currency: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  invoicedAmount: number;
  remainingAmount: number;
  status: string;
  items: Array<{
    itemId?: string | null;
    name: string;
    orderedQuantity: number;
    invoicedQuantity?: number;
    unitPrice: number;
    totalPrice?: number;
  }>;
}

interface InvoiceDetail {
  _id: string;
  invoiceNumber: string | null;
  poNumber: string | null;
  matchedPoNumber: string | null;
  vendorId: string | null;
  vendorName: string | null;
  vendorGSTIN?: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string | null;
  items: LineItem[];
  subtotal: number | null;
  taxAmount: number | null;
  totalAmount: number | null;
  extractionMeta?: {
    explicitlyExtracted?: string[];
    calculatedOrInferred?: string[];
    bundledItemsDetected?: boolean;
    taxHandling?: string;
    confidenceNotes?: string[];
  };
  rawExtractedJson?: unknown;
  extractedText: string;
  ocrApplied: boolean;
  ocrConfidence: number | null;
  sourceFileName: string;
  sourceMimeType: string;
  purchaseOrder: MatchedPO | null;
  candidatePurchaseOrders: CandidatePO[];
  decision: string;
  decisionExplanation: string;
  recommendedAction: string;
  validationResults: ValidationResult[];
  discrepancies: Discrepancy[];
  processingTimeline: TimelineStep[];
  tolerancePercentUsed: number;
  poDeducted: boolean;
}

export default function InvoiceDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;

  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null);
  const [hasPreviewFile, setHasPreviewFile] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [reprocessing, setReprocessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadDetail = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch(`/api/invoice/${id}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Invoice not found");
        if (!active) return;
        setInvoice(data.invoice);
        setHasPreviewFile(Boolean(data.hasPreviewFile));
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load invoice");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [id, refreshKey]);

  const handleReprocess = async (assignPoNumber?: string) => {
    setReprocessing(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/invoice/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceId: id,
          ...(assignPoNumber ? { assignPoNumber } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Reprocessing failed");
      setMessage(
        assignPoNumber
          ? `Assigned PO ${assignPoNumber} and reprocessed invoice.`
          : "Invoice reprocessed against latest vendor, PO, and tolerance settings."
      );
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reprocessing failed");
    } finally {
      setReprocessing(false);
    }
  };

  if (loading) return <p className="text-sm text-slate-600">Loading invoice analysis...</p>;
  if (!invoice) {
    return (
      <div className="space-y-3">
        <Link href="/invoice" className="text-sm font-medium text-blue-600 hover:underline">
          ← Back to Invoices
        </Link>
        <p className="text-sm text-rose-700">{error || "Invoice not found."}</p>
      </div>
    );
  }

  const po = invoice.purchaseOrder;
  const currency = invoice.currency || po?.currency || "INR";
  const isImage = invoice.sourceMimeType?.startsWith("image/");
  const isPdf = invoice.sourceMimeType === "application/pdf";

  const decisionBannerColor =
    invoice.decision === "APPROVED"
      ? "border-emerald-300 bg-emerald-50 text-emerald-950"
      : invoice.decision === "REJECTED"
        ? "border-rose-300 bg-rose-50 text-rose-950"
        : "border-amber-300 bg-amber-50 text-amber-950";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/invoice" className="text-sm font-medium text-blue-600 hover:underline">
            ← Back to Invoices
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold text-slate-900">
              {invoice.invoiceNumber || invoice.sourceFileName}
            </h1>
            <StatusBadge status={invoice.decision} />
            {invoice.ocrApplied && (
              <span className="rounded bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700">
                OCR Applied ({invoice.ocrConfidence ?? "N/A"}%)
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-slate-600">
            File: {invoice.sourceFileName} &middot; Tolerance applied: {invoice.tolerancePercentUsed}%
          </p>
        </div>

        <button
          onClick={() => handleReprocess()}
          disabled={reprocessing}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {reprocessing ? "Reprocessing..." : "Reprocess Invoice"}
        </button>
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

      {/* Decision & Recommended Action */}
      <section className={`rounded-lg border p-5 ${decisionBannerColor}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">Final Decision: {invoice.decision.replace("_", " ")}</h2>
          {invoice.poDeducted && po && (
            <span className="rounded bg-white/80 px-2.5 py-1 text-xs font-semibold text-emerald-800">
              Deducted from PO {po.poNumber}
            </span>
          )}
        </div>
        <p className="mt-2 text-sm">{invoice.decisionExplanation}</p>
        <p className="mt-2 text-xs font-medium opacity-90">
          Recommended Next Action: {invoice.recommendedAction}
        </p>
      </section>

      {/* Candidate POs (Edge Case 2: Ambiguous Match) */}
      {invoice.candidatePurchaseOrders &&
        invoice.candidatePurchaseOrders.length > 0 &&
        !po && (
          <section className="rounded-lg border border-amber-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-900">
              Candidate Purchase Orders Found ({invoice.candidatePurchaseOrders.length})
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Because the PO reference was missing or ambiguous, select the intended Purchase Order below to link and reprocess:
            </p>
            <div className="mt-4 space-y-2.5">
              {invoice.candidatePurchaseOrders.map((cand) => (
                <div
                  key={cand.poNumber}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-4 py-3"
                >
                  <div>
                    <div className="font-semibold text-slate-900">
                      {cand.poNumber} &middot; {cand.vendorName} (Score: {cand.score})
                    </div>
                    <div className="text-xs text-slate-600">
                      Total: {formatMoney(cand.totalAmount, cand.currency)} &middot; Remaining:{" "}
                      {formatMoney(cand.remainingAmount, cand.currency)} &middot; {cand.matchReason}
                    </div>
                  </div>
                  <button
                    onClick={() => handleReprocess(cand.poNumber)}
                    disabled={reprocessing}
                    className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    Assign &amp; Reprocess
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

      {/* Side-by-Side Comparison: Extracted Invoice vs Matched PO */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="border-b border-slate-200 pb-3 text-base font-semibold text-slate-900">
            Extracted Invoice Data
          </h2>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Invoice Number</dt>
              <dd className="font-medium text-slate-900">{invoice.invoiceNumber || "null (Missing)"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Referenced PO #</dt>
              <dd className="font-medium text-slate-900">{invoice.poNumber || "null (Missing)"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Vendor Name</dt>
              <dd className="font-medium text-slate-900">{invoice.vendorName || "null"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Vendor ID</dt>
              <dd className="font-mono text-xs text-slate-800">{invoice.vendorId || "null"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Invoice Date</dt>
              <dd className="font-medium text-slate-900">
                {invoice.invoiceDate ? new Date(invoice.invoiceDate).toLocaleDateString() : "null"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Due Date</dt>
              <dd className="font-medium text-slate-900">
                {invoice.dueDate ? new Date(invoice.dueDate).toLocaleDateString() : "null"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Subtotal / Tax</dt>
              <dd className="font-medium text-slate-900">
                {formatMoney(invoice.subtotal, currency)} / {formatMoney(invoice.taxAmount, currency)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Total Amount</dt>
              <dd className="text-base font-bold text-slate-900">
                {formatMoney(invoice.totalAmount, currency)}
              </dd>
            </div>
          </dl>

          <h3 className="mt-5 text-xs font-semibold uppercase text-slate-500">
            Invoice Line Items ({invoice.items.length})
          </h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">Qty</th>
                  <th className="px-3 py-2">Unit Price</th>
                  <th className="px-3 py-2">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {invoice.items.map((it, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2 font-medium text-slate-800">
                      {it.name}
                      {it.isBundled && (
                        <span className="ml-1 rounded bg-slate-100 px-1 text-[10px] text-slate-500">
                          Bundled
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">{it.quantity ?? "—"}</td>
                    <td className="px-3 py-2">{formatMoney(it.unitPrice, currency)}</td>
                    <td className="px-3 py-2">
                      {formatMoney(
                        it.totalPrice ??
                          (it.quantity !== null && it.unitPrice !== null
                            ? it.quantity * it.unitPrice
                            : null),
                        currency
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Matched Purchase Order
            </h2>
            {po && (
              <Link
                href={`/po/${po._id}`}
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                Open PO {po.poNumber} →
              </Link>
            )}
          </div>

          {!po ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No single Purchase Order matched for this invoice.
            </div>
          ) : (
            <>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-slate-500">PO Number</dt>
                  <dd className="font-medium text-slate-900">{po.poNumber}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">PO Status</dt>
                  <dd>
                    <StatusBadge status={po.status} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Vendor Name</dt>
                  <dd className="font-medium text-slate-900">{po.vendorName}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Currency</dt>
                  <dd className="font-medium text-slate-900">{po.currency}</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">PO Total</dt>
                  <dd className="font-semibold text-slate-900">
                    {formatMoney(po.totalAmount, po.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Remaining Balance</dt>
                  <dd className="font-bold text-emerald-700">
                    {formatMoney(po.remainingAmount, po.currency)}
                  </dd>
                </div>
              </dl>

              <h3 className="mt-5 text-xs font-semibold uppercase text-slate-500">
                PO Line Items ({po.items.length})
              </h3>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Item</th>
                      <th className="px-3 py-2">Ordered</th>
                      <th className="px-3 py-2">Invoiced</th>
                      <th className="px-3 py-2">Unit Price</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {po.items.map((it, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-2 font-medium text-slate-800">{it.name}</td>
                        <td className="px-3 py-2">{it.orderedQuantity}</td>
                        <td className="px-3 py-2">{it.invoicedQuantity ?? 0}</td>
                        <td className="px-3 py-2">{formatMoney(it.unitPrice, po.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Detected Discrepancies */}
      {invoice.discrepancies && invoice.discrepancies.length > 0 && (
        <section className="rounded-lg border border-rose-200 bg-white p-5">
          <h2 className="mb-3 text-base font-semibold text-slate-900">
            Detected Discrepancies ({invoice.discrepancies.length})
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Field</th>
                  <th className="px-4 py-2.5">Expected</th>
                  <th className="px-4 py-2.5">Actual</th>
                  <th className="px-4 py-2.5">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {invoice.discrepancies.map((d, i) => (
                  <tr key={i}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">
                      {d.field}
                      {d.itemName ? ` (${d.itemName})` : ""}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{String(d.expected ?? "—")}</td>
                    <td className="px-4 py-2.5 font-medium text-rose-700">{String(d.actual ?? "—")}</td>
                    <td className="px-4 py-2.5 text-slate-600">{d.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Deterministic Validation Rules Breakdown */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Validation Rules Breakdown
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Rule</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Expected</th>
                <th className="px-5 py-3">Actual</th>
                <th className="px-5 py-3">Explanation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {invoice.validationResults.map((rule) => (
                <tr key={rule.ruleId}>
                  <td className="px-5 py-3 font-medium text-slate-900">{rule.ruleName}</td>
                  <td className="px-5 py-3">
                    <StatusBadge status={rule.status} />
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-600">
                    {rule.expected !== null && rule.expected !== undefined
                      ? String(rule.expected)
                      : "—"}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-800">
                    {rule.actual !== null && rule.actual !== undefined
                      ? String(rule.actual)
                      : "—"}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-700">{rule.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Processing Timeline & Original Document Preview */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="mb-4 text-base font-semibold text-slate-900">
            Processing Timeline (Audit Trail)
          </h2>
          <ol className="space-y-3">
            {invoice.processingTimeline.map((step) => (
              <li
                key={step.step}
                className="flex items-start gap-3 rounded-md border border-slate-100 bg-slate-50 p-3"
              >
                <span
                  className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    step.status === "completed"
                      ? "bg-emerald-600 text-white"
                      : step.status === "failed"
                        ? "bg-rose-600 text-white"
                        : "bg-slate-300 text-slate-700"
                  }`}
                >
                  {step.step}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">{step.name}</span>
                    <span className="text-[11px] uppercase text-slate-500">{step.status}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">{step.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        {/* Original Document Preview */}
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="mb-4 text-base font-semibold text-slate-900">
            Original Document Preview
          </h2>
          {hasPreviewFile && isImage && (
            <div className="overflow-auto rounded-md border border-slate-200 bg-slate-50 p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/invoice/${invoice._id}/file`}
                alt={invoice.sourceFileName}
                className="mx-auto max-h-[520px] object-contain"
              />
            </div>
          )}
          {hasPreviewFile && isPdf && (
            <iframe
              src={`/api/invoice/${invoice._id}/file`}
              title={invoice.sourceFileName}
              className="h-[520px] w-full rounded-md border border-slate-200"
            />
          )}
          {(!hasPreviewFile || (!isImage && !isPdf)) && (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4">
              <p className="mb-2 text-xs font-medium text-slate-500">
                Inline binary preview is supported for PDF and image files. Extracted text preview for{" "}
                <span className="font-semibold text-slate-700">{invoice.sourceFileName}</span>:
              </p>
              <pre className="max-h-[460px] overflow-auto whitespace-pre-wrap text-xs text-slate-800">
                {invoice.extractedText}
              </pre>
            </div>
          )}
        </div>
      </section>

      {/* Expandable Extracted Text & Structured JSON */}
      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
        {invoice.extractionMeta && (
          <div className="rounded-md bg-slate-50 p-3 text-xs text-slate-700">
            <strong>Extraction Transparency:</strong> Tax handling:{" "}
            <span className="font-mono">{invoice.extractionMeta.taxHandling || "none"}</span>
            {invoice.extractionMeta.explicitlyExtracted &&
              invoice.extractionMeta.explicitlyExtracted.length > 0 && (
                <span>
                  {" "}
                  &middot; Explicitly extracted:{" "}
                  {invoice.extractionMeta.explicitlyExtracted.join(", ")}
                </span>
              )}
            {invoice.extractionMeta.calculatedOrInferred &&
              invoice.extractionMeta.calculatedOrInferred.length > 0 && (
                <span>
                  {" "}
                  &middot; Calculated/Inferred:{" "}
                  {invoice.extractionMeta.calculatedOrInferred.join(", ")}
                </span>
              )}
          </div>
        )}

        <details>
          <summary className="cursor-pointer text-sm font-medium text-blue-600">
            Show Raw Extracted Document Text
          </summary>
          <pre className="mt-3 max-h-96 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-4 text-xs text-slate-800 whitespace-pre-wrap">
            {invoice.extractedText}
          </pre>
        </details>

        <details>
          <summary className="cursor-pointer text-sm font-medium text-blue-600">
            Show Structured Extraction JSON
          </summary>
          <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-slate-900 p-4 text-xs text-slate-100">
            {JSON.stringify(invoice.rawExtractedJson, null, 2)}
          </pre>
        </details>
      </section>
    </div>
  );
}
