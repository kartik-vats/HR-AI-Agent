"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { StatusBadge } from "../../components/StatusBadge";
import { useCurrency } from "../../components/CurrencyProvider";
import { formatMoney, SUPPORTED_CURRENCIES } from "../../lib/money";

interface LineItem {
  itemId?: string | null;
  name: string;
  description?: string | null;
  quantity: number | null;
  unitPrice: number | null;
  discount?: number | null;
  taxRate?: number | null;
  taxAmount?: number | null;
  subtotal?: number | null;
  totalPrice?: number | null;
  isBundled?: boolean;
  isHandwritten?: boolean;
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

interface AvailablePOOption {
  _id: string;
  poNumber: string;
  vendorName: string;
  remainingAmount: number;
  currency: string;
  status: string;
}

interface AvailableEngines {
  gemini: { configured: boolean; model: string };
  qwenVision: { configured: boolean; model: string };
  tesseract: { configured: boolean; model: string };
}

interface InvoiceDetail {
  _id: string;
  invoiceNumber: string | null;
  poNumber: string | null;
  matchedPoNumber: string | null;
  vendorId: string | null;
  vendorName: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string | null;
  originalCurrency?: string | null;
  normalizedCurrency?: string | null;
  normalizedTotalAmount?: number | null;
  exchangeRateUsed?: number | null;
  exchangeRateDate?: string | null;
  exchangeRateProvider?: string | null;
  exchangeRateIsStale?: boolean;
  items: LineItem[];
  subtotal: number | null;
  discountAmount?: number | null;
  taxAmount: number | null;
  totalAmount: number | null;
  extractionMeta?: {
    explicitlyExtracted?: string[];
    calculatedOrInferred?: string[];
    bundledItemsDetected?: boolean;
    taxHandling?: string;
    confidenceNotes?: string[];
    ambiguousValues?: string[];
  };
  rawExtractedJson?: unknown;
  extractedText: string;
  extractionStatus?: string;
  extractionEngine?: string | null;
  aiProvider?: string | null;
  aiModel?: string | null;
  fallbackTriggered?: boolean;
  fallbackReason?: string | null;
  technicalFailures?: string[];
  imageQualityWarnings?: string[];
  preprocessingApplied?: string[];
  uncertainFields?: Array<{ field: string; reason: string; supportingText?: string | null }>;
  conflictingFields?: Array<{
    field: string;
    previousValue: string | number | null;
    newValue: string | number | null;
    previousEngine: string;
    newEngine: string;
  }>;
  ocrWordConfidences?: Array<{ text: string; confidence: number; mappedField?: string | null }>;
  pageExtractionSummary?: string[];
  processingDurationMs?: number | null;
  ocrApplied: boolean;
  ocrConfidence: number | null;
  sourceFileName: string;
  sourceMimeType: string;
  purchaseOrder: {
    _id: string;
    poNumber: string;
    vendorName: string;
    currency: string;
    totalAmount: number;
    remainingAmount: number;
    status: string;
    items: Array<{
      name: string;
      orderedQuantity: number;
      invoicedQuantity?: number;
      unitPrice: number;
    }>;
  } | null;
  candidatePurchaseOrders: CandidatePO[];
  decision: string;
  decisionExplanation: string;
  recommendedAction: string;
  validationResults: ValidationResult[];
  discrepancies: Discrepancy[];
  processingTimeline: TimelineStep[];
  tolerancePercentUsed: number;
  poDeducted: boolean;
  correctionHistory?: Array<{
    timestamp: string;
    originalValues: Record<string, unknown>;
    correctedValues: Record<string, unknown>;
    reason: string;
    previousDecision: string;
    updatedDecision: string;
    originalExtractionMethod: string;
    manualVerificationStatus: string;
  }>;
  manualReviewCompleted?: boolean;
  resolutionAssistant?: {
    issueSummary: string;
    detectedProblems: string[];
    financialImpact: string;
    recommendedActions: string[];
    requiredCorrections: string[];
    suggestedNextSteps: string[];
    vendorEmailDraft: string;
    generatedAt: string;
    model: string;
    invalidated?: boolean;
  } | null;
  paymentStatus?: string;
  totalPaidAmount?: number;
  remainingPayableAmount?: number;
  paymentHistory?: Array<{
    amount: number;
    currency: string;
    exchangeRateUsed: number;
    amountInBaseCurrency: number;
    paymentDate: string;
    reference: string | null;
    method: string | null;
    recordedAt: string;
  }>;
}

export default function InvoiceDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const { currency: displayCurrency, formatFromInr } = useCurrency();

  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null);
  const [hasPreviewFile, setHasPreviewFile] = useState(false);
  const [availablePOs, setAvailablePOs] = useState<AvailablePOOption[]>([]);
  const [availableEngines, setAvailableEngines] = useState<AvailableEngines | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Human-in-the-loop edit state
  const [editMode, setEditMode] = useState(false);
  const [editInvoiceNumber, setEditInvoiceNumber] = useState("");
  const [editPoNumber, setEditPoNumber] = useState("");
  const [editVendorName, setEditVendorName] = useState("");
  const [editVendorId, setEditVendorId] = useState("");
  const [editCurrency, setEditCurrency] = useState("INR");
  const [editInvoiceDate, setEditInvoiceDate] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [editSubtotal, setEditSubtotal] = useState("");
  const [editDiscount, setEditDiscount] = useState("");
  const [editTax, setEditTax] = useState("");
  const [editTotal, setEditTotal] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");

  // Payment form state
  const [payAmount, setPayAmount] = useState("");
  const [payCurrency, setPayCurrency] = useState("INR");
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payRef, setPayRef] = useState("");
  const payMethod = "Bank Transfer / NEFT";

  // AI Resolution copy confirmation
  const [copiedEmail, setCopiedEmail] = useState(false);

  const reload = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch(`/api/invoice/${id}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Invoice not found");
        if (!active) return;

        const inv: InvoiceDetail = data.invoice;
        setInvoice(inv);
        setHasPreviewFile(Boolean(data.hasPreviewFile));
        setAvailablePOs(data.availablePOs || []);
        setAvailableEngines(data.availableEngines || null);

        setEditInvoiceNumber(inv.invoiceNumber || "");
        setEditPoNumber(inv.poNumber || "");
        setEditVendorName(inv.vendorName || "");
        setEditVendorId(inv.vendorId || "");
        setEditCurrency(inv.originalCurrency || inv.currency || "");
        setEditInvoiceDate(inv.invoiceDate ? new Date(inv.invoiceDate).toISOString().slice(0, 10) : "");
        setEditDueDate(inv.dueDate ? new Date(inv.dueDate).toISOString().slice(0, 10) : "");
        setEditSubtotal(inv.subtotal !== null && inv.subtotal !== undefined ? String(inv.subtotal) : "");
        setEditDiscount(inv.discountAmount !== null && inv.discountAmount !== undefined ? String(inv.discountAmount) : "");
        setEditTax(inv.taxAmount !== null && inv.taxAmount !== undefined ? String(inv.taxAmount) : "");
        setEditTotal(inv.totalAmount !== null && inv.totalAmount !== undefined ? String(inv.totalAmount) : "");

        const origCurr = inv.originalCurrency || inv.currency || "INR";
        setPayCurrency(origCurr);
        const remPay =
          inv.remainingPayableAmount !== null && inv.remainingPayableAmount !== undefined
            ? inv.remainingPayableAmount
            : inv.totalAmount ?? 0;
        setPayAmount(remPay > 0 ? String(remPay) : "");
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

  const handleManualExtract = async (engine?: "gemini" | "qwen_vision" | "tesseract") => {
    setBusyAction(engine || "retry");
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/invoice/${id}/extract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(engine ? { engine } : {}),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Extraction failed");
      setMessage(
        engine
          ? `Manual extraction via ${engine} completed.`
          : "Extraction retried successfully."
      );
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Extraction failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadClearer = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyAction("upload_clearer");
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/invoice/${id}/extract`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to process clearer document");
      setMessage(`Uploaded clearer copy "${file.name}" and re-extracted.`);
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setBusyAction(null);
      e.target.value = "";
    }
  };

  const handleSaveCorrections = async (
    requestedAction: "revalidate" | "reject",
    overridePoNumber?: string
  ) => {
    setBusyAction("save_correction");
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/invoice/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: correctionReason || "Manual review and verification",
          requestedAction,
          corrections: {
            invoiceNumber: editInvoiceNumber.trim() || null,
            poNumber: (overridePoNumber !== undefined ? overridePoNumber : editPoNumber).trim() || null,
            vendorName: editVendorName.trim() || null,
            vendorId: editVendorId.trim() || null,
            currency: editCurrency.trim() || null,
            invoiceDate: editInvoiceDate || null,
            dueDate: editDueDate || null,
            subtotal: editSubtotal !== "" ? Number(editSubtotal) : null,
            discountAmount: editDiscount !== "" ? Number(editDiscount) : null,
            taxAmount: editTax !== "" ? Number(editTax) : null,
            totalAmount: editTotal !== "" ? Number(editTotal) : null,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to apply corrections");
      setEditMode(false);
      setCorrectionReason("");
      setMessage(
        `Corrections saved and revalidated. Updated decision: ${data.invoice.decision}.`
      );
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Correction failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateResolution = async (forceRefresh = false) => {
    setBusyAction("resolution");
    setError(null);
    try {
      const res = await fetch(`/api/invoice/${id}/resolution`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceRefresh }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Resolution service failed");
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI Resolution unavailable");
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction("payment");
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/invoice/${id}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Number(payAmount),
          currency: payCurrency,
          paymentDate: payDate,
          reference: payRef || null,
          method: payMethod || null,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to record payment");
      setMessage(`Recorded payment of ${payAmount} ${payCurrency}.`);
      setPayRef("");
      reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payment recording failed");
    } finally {
      setBusyAction(null);
    }
  };

  if (loading) {
    return <p className="text-sm text-slate-600 dark:text-[#A3A3A3]">Loading invoice analysis...</p>;
  }
  if (!invoice) {
    return (
      <div className="space-y-3">
        <Link href="/invoice" className="app-link text-sm font-medium">
          ← Back to Invoices
        </Link>
        <p className="text-sm text-rose-700 dark:text-rose-400">{error || "Invoice not found."}</p>
      </div>
    );
  }

  const po = invoice.purchaseOrder;
  const origCurrency = invoice.originalCurrency || invoice.currency || "INR";
  const uncertainSet = new Set((invoice.uncertainFields || []).map((u) => u.field));
  const isImage = invoice.sourceMimeType?.startsWith("image/");
  const isPdf = invoice.sourceMimeType === "application/pdf";

  const fieldHighlight = (field: string) =>
    uncertainSet.has(field)
      ? "ring-1 ring-amber-400 bg-amber-50/70 dark:bg-amber-950/30 rounded px-1.5 py-0.5"
      : "";

  return (
    <div className="space-y-6">
      {/* Header + Extraction Controls (Section 1.7) */}
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
        <div>
          <Link href="/invoice" className="app-link text-sm font-medium">
            ← Back to Invoices
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900 dark:text-[#FAFAFA]">
              {invoice.invoiceNumber || invoice.sourceFileName}
            </h1>
            <StatusBadge status={invoice.decision} />
            {invoice.extractionStatus && <StatusBadge status={invoice.extractionStatus} />}
            {invoice.decision === "APPROVED" && (
              <StatusBadge status={invoice.paymentStatus || "Unpaid"} />
            )}
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-[#A3A3A3]">
            File: {invoice.sourceFileName} · Engine: {invoice.extractionEngine || "text_groq"}
            {invoice.aiModel ? ` (${invoice.aiModel})` : ""}
            {invoice.ocrApplied
              ? ` · Tesseract OCR: ${invoice.ocrConfidence ?? "N/A"}%`
              : ""}
            {invoice.processingDurationMs ? ` · ${invoice.processingDurationMs} ms` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => handleManualExtract()}
            disabled={busyAction !== null}
            className="app-card px-3 py-1.5 text-xs font-medium hover:border-blue-400 dark:hover:border-[#F97316] disabled:opacity-50"
          >
            {busyAction === "retry" ? "Retrying..." : "Retry Extraction"}
          </button>

          {availableEngines?.gemini.configured ? (
            <button
              onClick={() => handleManualExtract("gemini")}
              disabled={busyAction !== null}
              className="app-card px-3 py-1.5 text-xs font-medium hover:border-blue-400 dark:hover:border-[#F97316] disabled:opacity-50"
            >
              {busyAction === "gemini" ? "Running Gemini..." : "Process with Gemini"}
            </button>
          ) : (
            <span
              title="Set GEMINI_API_KEY in .env to enable Gemini multimodal extraction"
              className="app-card px-3 py-1.5 text-xs text-slate-400 dark:text-[#A3A3A3] opacity-60 cursor-not-allowed"
            >
              Gemini (Not Configured)
            </span>
          )}

          {availableEngines?.qwenVision.configured && (
            <button
              onClick={() => handleManualExtract("qwen_vision")}
              disabled={busyAction !== null}
              className="app-card px-3 py-1.5 text-xs font-medium hover:border-blue-400 dark:hover:border-[#F97316] disabled:opacity-50"
            >
              {busyAction === "qwen_vision" ? "Running Qwen..." : "Process with Qwen Vision"}
            </button>
          )}

          <button
            onClick={() => handleManualExtract("tesseract")}
            disabled={busyAction !== null}
            className="app-card px-3 py-1.5 text-xs font-medium hover:border-blue-400 dark:hover:border-[#F97316] disabled:opacity-50"
          >
            {busyAction === "tesseract" ? "Running OCR..." : "Process with Tesseract"}
          </button>

          <label className="app-card cursor-pointer px-3 py-1.5 text-xs font-medium hover:border-blue-400 dark:hover:border-[#F97316]">
            {busyAction === "upload_clearer" ? "Uploading..." : "Upload Clearer Document"}
            <input
              type="file"
              accept=".pdf,.docx,.png,.jpg,.jpeg"
              disabled={busyAction !== null}
              onChange={handleUploadClearer}
              className="hidden"
            />
          </label>

          <button
            onClick={() => setEditMode((v) => !v)}
            className="app-btn-primary rounded-md px-3.5 py-1.5 text-xs font-semibold"
          >
            {editMode ? "Close Review Editor" : "Edit / Complete Review"}
          </button>
        </div>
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

      {/* Decision Banner */}
      <section
        className={`rounded-lg border p-5 ${
          invoice.decision === "APPROVED"
            ? "border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-100"
            : invoice.decision === "REJECTED"
              ? "border-rose-300 bg-rose-50 text-rose-950 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-100"
              : "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">
            Final Decision: {invoice.decision.replace("_", " ")}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {invoice.poDeducted && po && (
              <span className="rounded bg-white/80 dark:bg-black/40 px-2.5 py-1 font-semibold">
                Allocated on PO {po.poNumber}
              </span>
            )}
            {invoice.fallbackTriggered && (
              <span className="rounded bg-amber-200/80 dark:bg-amber-900/60 px-2.5 py-1 font-semibold">
                Fallback Triggered: {invoice.fallbackReason}
              </span>
            )}
          </div>
        </div>
        <p className="mt-2 text-sm">{invoice.decisionExplanation}</p>
        <p className="mt-1.5 text-xs font-medium opacity-90">
          Recommended Action: {invoice.recommendedAction}
        </p>

        {/* Image quality, uncertain fields, or technical failure callouts */}
        {((invoice.imageQualityWarnings?.length || 0) > 0 ||
          (invoice.uncertainFields?.length || 0) > 0) && (
          <div className="mt-3 rounded border border-amber-300/70 dark:border-amber-700/70 bg-white/60 dark:bg-black/30 p-3 text-xs space-y-1">
            {invoice.imageQualityWarnings?.map((w, i) => (
              <div key={i}>• Quality notice: {w}</div>
            ))}
            {invoice.uncertainFields?.map((u, i) => (
              <div key={i}>
                • Uncertain field <strong>{u.field}</strong>: {u.reason}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Conflicting Fields Warning (Manual re-extraction) */}
      {invoice.conflictingFields && invoice.conflictingFields.length > 0 && (
        <section className="app-card border-amber-400 p-5">
          <h2 className="text-base font-semibold text-amber-800 dark:text-[#FDBA74]">
            Conflicting Extraction Values Detected
          </h2>
          <p className="mt-1 text-xs text-slate-600 dark:text-[#A3A3A3]">
            Verify which values are accurate using &quot;Edit / Complete Review&quot; below. Previously verified financial information was not silently overwritten.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="app-subtle text-slate-500 dark:text-[#A3A3A3]">
                <tr>
                  <th className="px-3 py-2">Field</th>
                  <th className="px-3 py-2">Previous ({invoice.conflictingFields[0].previousEngine})</th>
                  <th className="px-3 py-2">New ({invoice.conflictingFields[0].newEngine})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
                {invoice.conflictingFields.map((c, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2 font-semibold">{c.field}</td>
                    <td className="px-3 py-2">{String(c.previousValue)}</td>
                    <td className="px-3 py-2 font-semibold text-amber-700 dark:text-[#FDBA74]">
                      {String(c.newValue)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Human-in-the-Loop Review & Correction Form (Section 2) */}
      {editMode && (
        <section className="app-card p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
              Human-in-the-Loop Correction &amp; Manual Verification
            </h2>
            <span className="text-xs text-slate-500 dark:text-[#A3A3A3]">
              Mandatory financial &amp; duplicate safeguards still apply on revalidation
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Invoice Number {uncertainSet.has("invoiceNumber") ? "(Uncertain)" : ""}
              </label>
              <input
                type="text"
                value={editInvoiceNumber}
                onChange={(e) => setEditInvoiceNumber(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Purchase Order (Manual Selection)
              </label>
              <select
                value={editPoNumber}
                onChange={(e) => setEditPoNumber(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              >
                <option value="">-- No PO Selected --</option>
                {availablePOs.map((opt) => (
                  <option key={opt._id} value={opt.poNumber}>
                    {opt.poNumber} · {opt.vendorName} (Rem: {formatMoney(opt.remainingAmount, opt.currency)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Vendor Name {uncertainSet.has("vendorName") ? "(Uncertain)" : ""}
              </label>
              <input
                type="text"
                value={editVendorName}
                onChange={(e) => setEditVendorName(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Document Currency {uncertainSet.has("currency") ? "(Missing/Uncertain)" : ""}
              </label>
              <select
                value={editCurrency}
                onChange={(e) => setEditCurrency(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              >
                <option value="">-- Select Currency --</option>
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} ({c.symbol}) — {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Invoice Date
              </label>
              <input
                type="date"
                value={editInvoiceDate}
                onChange={(e) => setEditInvoiceDate(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Due Date
              </label>
              <input
                type="date"
                value={editDueDate}
                onChange={(e) => setEditDueDate(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Subtotal
              </label>
              <input
                type="number"
                step="any"
                value={editSubtotal}
                onChange={(e) => setEditSubtotal(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Tax Amount
              </label>
              <input
                type="number"
                step="any"
                value={editTax}
                onChange={(e) => setEditTax(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Discount Amount
              </label>
              <input
                type="number"
                step="any"
                value={editDiscount}
                onChange={(e) => setEditDiscount(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Total Amount {uncertainSet.has("totalAmount") ? "(Uncertain)" : ""}
              </label>
              <input
                type="number"
                step="any"
                value={editTotal}
                onChange={(e) => setEditTotal(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Reason for Correction / Reviewer Explanation *
              </label>
              <input
                type="text"
                value={correctionReason}
                onChange={(e) => setCorrectionReason(e.target.value)}
                placeholder="e.g. Verified handwritten total against scanned receipt"
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 dark:border-[#383838] pt-4">
            <button
              type="button"
              onClick={() => handleSaveCorrections("reject")}
              disabled={busyAction !== null}
              className="rounded-md border border-rose-300 dark:border-rose-800 px-4 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50"
            >
              Reject Invoice
            </button>
            <button
              type="button"
              onClick={() => handleSaveCorrections("revalidate")}
              disabled={busyAction !== null}
              className="app-btn-primary rounded-md px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {busyAction === "save_correction"
                ? "Revalidating..."
                : "Verify Corrections & Revalidate"}
            </button>
          </div>
        </section>
      )}

      {/* Candidate POs (Missing/Ambiguous PO) */}
      {invoice.candidatePurchaseOrders &&
        invoice.candidatePurchaseOrders.length > 0 &&
        !po && (
          <section className="app-card p-5">
            <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
              Candidate Purchase Orders ({invoice.candidatePurchaseOrders.length})
            </h2>
            <div className="mt-3 space-y-2.5">
              {invoice.candidatePurchaseOrders.map((cand) => (
                <div
                  key={cand.poNumber}
                  className="app-subtle flex flex-wrap items-center justify-between gap-3 rounded-md border px-4 py-3"
                >
                  <div>
                    <div className="font-semibold text-sm">
                      {cand.poNumber} · {cand.vendorName} (Score: {cand.score})
                    </div>
                    <div className="text-xs text-slate-600 dark:text-[#A3A3A3]">
                      Total: {formatMoney(cand.totalAmount, cand.currency)} · Remaining:{" "}
                      {formatMoney(cand.remainingAmount, cand.currency)} · {cand.matchReason}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setEditPoNumber(cand.poNumber);
                      void handleSaveCorrections("revalidate", cand.poNumber);
                    }}
                    disabled={busyAction !== null}
                    className="app-btn-primary rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                  >
                    Assign &amp; Revalidate
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

      {/* AI-Powered Resolution Assistant (Section 3) */}
      {(invoice.decision === "NEEDS_REVIEW" || invoice.decision === "REJECTED") && (
        <section className="app-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
                AI-Powered Resolution Assistant
              </h2>
              <p className="text-xs text-slate-500 dark:text-[#A3A3A3]">
                Advisory guidance generated via Groq using deterministic validation results. Does not modify records automatically.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {invoice.resolutionAssistant && (
                <button
                  onClick={() => handleGenerateResolution(true)}
                  disabled={busyAction !== null}
                  className="app-card px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                >
                  Refresh
                </button>
              )}
              <button
                onClick={() => handleGenerateResolution(false)}
                disabled={busyAction !== null}
                className="app-btn-primary rounded-md px-4 py-2 text-xs font-semibold disabled:opacity-50"
              >
                {busyAction === "resolution"
                  ? "Generating Resolution..."
                  : invoice.resolutionAssistant && !invoice.resolutionAssistant.invalidated
                    ? "View / Regenerate Resolution"
                    : "Generate AI Resolution"}
              </button>
            </div>
          </div>

          {invoice.resolutionAssistant && (
            <div className="space-y-4 border-t border-slate-200 dark:border-[#383838] pt-4 text-sm">
              {invoice.resolutionAssistant.invalidated && (
                <div className="rounded bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  Invoice details changed since this recommendation was generated. Click Refresh for updated advice.
                </div>
              )}

              <div className="app-subtle rounded-md border p-3.5">
                <div className="text-xs font-semibold uppercase text-slate-500 dark:text-[#A3A3A3]">
                  Issue Summary
                </div>
                <p className="mt-1">{invoice.resolutionAssistant.issueSummary}</p>
                {invoice.resolutionAssistant.financialImpact && (
                  <p className="mt-2 text-xs font-medium text-amber-700 dark:text-[#FDBA74]">
                    Financial Impact: {invoice.resolutionAssistant.financialImpact}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="app-subtle rounded-md border p-3.5">
                  <div className="text-xs font-semibold uppercase text-slate-500 dark:text-[#A3A3A3]">
                    Detected Problems &amp; Required Corrections
                  </div>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-xs">
                    {invoice.resolutionAssistant.detectedProblems.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                    {invoice.resolutionAssistant.requiredCorrections.map((c, i) => (
                      <li key={`rc-${i}`} className="font-medium">
                        Correction: {c}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="app-subtle rounded-md border p-3.5">
                  <div className="text-xs font-semibold uppercase text-slate-500 dark:text-[#A3A3A3]">
                    Recommended Actions &amp; Next Steps
                  </div>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-xs">
                    {invoice.resolutionAssistant.recommendedActions.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                    {invoice.resolutionAssistant.suggestedNextSteps.map((s, i) => (
                      <li key={`ns-${i}`}>{s}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {invoice.resolutionAssistant.vendorEmailDraft && (
                <div className="app-subtle rounded-md border p-3.5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase text-slate-500 dark:text-[#A3A3A3]">
                      Vendor Communication Email Draft (Manual Send Only)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(
                          invoice.resolutionAssistant?.vendorEmailDraft || ""
                        );
                        setCopiedEmail(true);
                        setTimeout(() => setCopiedEmail(false), 2000);
                      }}
                      className="app-card px-2.5 py-1 text-xs font-medium"
                    >
                      {copiedEmail ? "Copied!" : "Copy Email"}
                    </button>
                  </div>
                  <pre className="whitespace-pre-wrap text-xs text-slate-800 dark:text-[#FAFAFA]">
                    {invoice.resolutionAssistant.vendorEmailDraft}
                  </pre>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Payment Tracking Panel (Section 6.2 — Approved Invoices Only) */}
      {invoice.decision === "APPROVED" && (
        <section className="app-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-[#FAFAFA]">
                Payment Tracking
              </h2>
              <p className="text-xs text-slate-500 dark:text-[#A3A3A3]">
                Paid: {formatMoney(invoice.totalPaidAmount ?? 0, origCurrency)} · Remaining Payable:{" "}
                <strong>
                  {formatMoney(
                    invoice.remainingPayableAmount ?? invoice.totalAmount ?? 0,
                    origCurrency
                  )}
                </strong>
                {invoice.dueDate
                  ? ` · Due: ${new Date(invoice.dueDate).toLocaleDateString()}`
                  : " · Due date unavailable"}
              </p>
            </div>
            <StatusBadge status={invoice.paymentStatus || "Unpaid"} />
          </div>

          {(invoice.remainingPayableAmount ?? invoice.totalAmount ?? 0) > 0 && (
            <form
              onSubmit={handleRecordPayment}
              className="grid grid-cols-1 gap-3 border-t border-slate-200 dark:border-[#383838] pt-4 sm:grid-cols-5"
            >
              <input
                type="number"
                step="any"
                required
                min="0.01"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                placeholder="Amount"
                className="app-input px-3 py-1.5 text-xs"
              />
              <select
                value={payCurrency}
                onChange={(e) => setPayCurrency(e.target.value)}
                className="app-input px-3 py-1.5 text-xs"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code}
                  </option>
                ))}
              </select>
              <input
                type="date"
                required
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="app-input px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="Ref / UTR #"
                className="app-input px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                disabled={busyAction !== null}
                className="app-btn-primary rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {busyAction === "payment" ? "Recording..." : "Record Payment"}
              </button>
            </form>
          )}

          {invoice.paymentHistory && invoice.paymentHistory.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="app-subtle text-slate-500 dark:text-[#A3A3A3]">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Base (INR)</th>
                    <th className="px-3 py-2">Reference</th>
                    <th className="px-3 py-2">Method</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
                  {invoice.paymentHistory.map((p, i) => (
                    <tr key={i}>
                      <td className="px-3 py-2">{p.paymentDate}</td>
                      <td className="px-3 py-2 font-semibold">
                        {formatMoney(p.amount, p.currency)}
                      </td>
                      <td className="px-3 py-2">{formatMoney(p.amountInBaseCurrency, "INR")}</td>
                      <td className="px-3 py-2">{p.reference || "—"}</td>
                      <td className="px-3 py-2">{p.method || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Side-by-Side Comparison: Extracted Invoice vs Original Preview */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="app-card p-5">
          <h2 className="border-b border-slate-200 dark:border-[#383838] pb-3 text-base font-semibold">
            Extracted Invoice Information
          </h2>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <div className={fieldHighlight("invoiceNumber")}>
              <dt className="text-xs text-slate-500 dark:text-[#A3A3A3]">Invoice Number</dt>
              <dd className="font-medium">{invoice.invoiceNumber || "null (Missing)"}</dd>
            </div>
            <div className={fieldHighlight("poNumber")}>
              <dt className="text-xs text-slate-500 dark:text-[#A3A3A3]">Referenced PO #</dt>
              <dd className="font-medium">{invoice.poNumber || "null (Missing)"}</dd>
            </div>
            <div className={fieldHighlight("vendorName")}>
              <dt className="text-xs text-slate-500 dark:text-[#A3A3A3]">Vendor Name</dt>
              <dd className="font-medium">{invoice.vendorName || "null"}</dd>
            </div>
            <div className={fieldHighlight("currency")}>
              <dt className="text-xs text-slate-500 dark:text-[#A3A3A3]">Original Currency</dt>
              <dd className="font-medium">{invoice.originalCurrency || invoice.currency || "null"}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-[#A3A3A3]">Invoice Date / Due Date</dt>
              <dd className="text-xs font-medium">
                {invoice.invoiceDate ? new Date(invoice.invoiceDate).toLocaleDateString() : "null"} /{" "}
                {invoice.dueDate ? new Date(invoice.dueDate).toLocaleDateString() : "null"}
              </dd>
            </div>
            <div className={fieldHighlight("totalAmount")}>
              <dt className="text-xs text-slate-500 dark:text-[#A3A3A3]">Total Amount</dt>
              <dd className="font-bold">
                {formatMoney(invoice.totalAmount, origCurrency)}
                {origCurrency !== displayCurrency && invoice.normalizedTotalAmount !== null && (
                  <div className="text-xs font-normal text-slate-500 dark:text-[#A3A3A3]">
                    Display ({displayCurrency}): {formatFromInr(invoice.normalizedTotalAmount)}
                  </div>
                )}
              </dd>
            </div>
          </dl>

          {invoice.exchangeRateUsed && origCurrency !== "INR" && (
            <p className="mt-3 text-xs text-slate-500 dark:text-[#A3A3A3]">
              Accounting FX Rate: 1 {origCurrency} = {invoice.exchangeRateUsed} INR (
              {invoice.exchangeRateProvider}, {invoice.exchangeRateDate})
            </p>
          )}

          <h3 className="mt-5 text-xs font-semibold uppercase text-slate-500 dark:text-[#A3A3A3]">
            Line Items ({invoice.items.length})
          </h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="app-subtle text-slate-500 dark:text-[#A3A3A3]">
                <tr>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2">Qty</th>
                  <th className="px-3 py-2">Unit Price</th>
                  <th className="px-3 py-2">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
                {invoice.items.map((it, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2 font-medium">
                      {it.name}
                      {it.isHandwritten && (
                        <span className="ml-1 rounded bg-amber-100 dark:bg-amber-950/60 px-1 text-[10px] text-amber-800 dark:text-amber-300">
                          Handwritten
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">{it.quantity ?? "—"}</td>
                    <td className="px-3 py-2">{formatMoney(it.unitPrice, origCurrency)}</td>
                    <td className="px-3 py-2">
                      {formatMoney(
                        it.totalPrice ??
                          (it.quantity !== null && it.unitPrice !== null
                            ? it.quantity * it.unitPrice
                            : null),
                        origCurrency
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Original Document Preview */}
        <div className="app-card p-5">
          <h2 className="border-b border-slate-200 dark:border-[#383838] pb-3 text-base font-semibold">
            Original Uploaded Document
          </h2>
          <div className="mt-4">
            {hasPreviewFile && isImage && (
              <div className="app-subtle overflow-auto rounded-md border p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/invoice/${invoice._id}/file`}
                  alt={invoice.sourceFileName}
                  className="mx-auto max-h-[480px] object-contain"
                />
              </div>
            )}
            {hasPreviewFile && isPdf && (
              <iframe
                src={`/api/invoice/${invoice._id}/file`}
                title={invoice.sourceFileName}
                className="h-[480px] w-full rounded-md border border-slate-200 dark:border-[#383838]"
              />
            )}
            {(!hasPreviewFile || (!isImage && !isPdf)) && (
              <pre className="app-subtle max-h-[460px] overflow-auto rounded-md border p-4 whitespace-pre-wrap text-xs">
                {invoice.extractedText}
              </pre>
            )}
          </div>
        </div>
      </section>

      {/* Matched Purchase Order + Validation Breakdown */}
      <section className="app-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#383838] px-5 py-4">
          <h2 className="text-base font-semibold">
            Deterministic Validation Rules Breakdown
          </h2>
          {po && (
            <Link href={`/po/${po._id}`} className="app-link text-xs font-medium">
              Matched PO: {po.poNumber} (Rem: {formatMoney(po.remainingAmount, po.currency)}) →
            </Link>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="app-subtle text-xs uppercase text-slate-500 dark:text-[#A3A3A3]">
              <tr>
                <th className="px-5 py-3">Rule</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Expected</th>
                <th className="px-5 py-3">Actual</th>
                <th className="px-5 py-3">Explanation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
              {invoice.validationResults.map((rule) => (
                <tr key={rule.ruleId}>
                  <td className="px-5 py-3 font-medium">{rule.ruleName}</td>
                  <td className="px-5 py-3">
                    <StatusBadge status={rule.status} />
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-500 dark:text-[#A3A3A3]">
                    {rule.expected !== null && rule.expected !== undefined
                      ? String(rule.expected)
                      : "—"}
                  </td>
                  <td className="px-5 py-3 text-xs">
                    {rule.actual !== null && rule.actual !== undefined
                      ? String(rule.actual)
                      : "—"}
                  </td>
                  <td className="px-5 py-3 text-xs">{rule.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Processing Timeline & Manual Correction History */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="app-card p-5">
          <h2 className="mb-4 text-base font-semibold">Processing Timeline (Audit Trail)</h2>
          <ol className="space-y-2.5">
            {invoice.processingTimeline.map((s) => (
              <li
                key={s.step}
                className="app-subtle flex items-start gap-3 rounded-md border p-3"
              >
                <span
                  className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${
                    s.status === "completed"
                      ? "bg-emerald-600"
                      : s.status === "failed"
                        ? "bg-rose-600"
                        : "bg-slate-400"
                  }`}
                >
                  {s.step}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between text-sm font-semibold">
                    <span>{s.name}</span>
                    <span className="text-[11px] uppercase text-slate-500 dark:text-[#A3A3A3]">
                      {s.status}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-[#A3A3A3]">{s.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <div className="app-card p-5 space-y-4">
          <h2 className="text-base font-semibold">Manual Correction History &amp; Raw Data</h2>
          {(!invoice.correctionHistory || invoice.correctionHistory.length === 0) ? (
            <p className="text-xs text-slate-500 dark:text-[#A3A3A3]">
              No manual corrections recorded yet.
            </p>
          ) : (
            <div className="space-y-2.5">
              {invoice.correctionHistory.map((c, idx) => (
                <div key={idx} className="app-subtle rounded-md border p-3 text-xs">
                  <div className="font-semibold">
                    {new Date(c.timestamp).toLocaleString()} · {c.previousDecision} →{" "}
                    {c.updatedDecision}
                  </div>
                  <div className="mt-1 text-slate-600 dark:text-[#A3A3A3]">
                    Reason: {c.reason}
                  </div>
                </div>
              ))}
            </div>
          )}

          <details>
            <summary className="app-link cursor-pointer text-xs font-medium">
              Show Raw Extracted Text
            </summary>
            <pre className="app-subtle mt-2 max-h-60 overflow-auto rounded border p-3 whitespace-pre-wrap text-xs">
              {invoice.extractedText}
            </pre>
          </details>

          <details>
            <summary className="app-link cursor-pointer text-xs font-medium">
              Show Structured JSON
            </summary>
            <pre className="mt-2 max-h-60 overflow-auto rounded bg-slate-900 p-3 text-xs text-slate-100">
              {JSON.stringify(invoice.rawExtractedJson, null, 2)}
            </pre>
          </details>
        </div>
      </section>
    </div>
  );
}
