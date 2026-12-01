import Decimal from "decimal.js";
import Invoice from "../models/Invoice";
import PurchaseOrder from "../models/PurchaseOrder";
import Vendor from "../models/Vendor";
import { convertAmountDecimal, getAllReferenceRates } from "./currency";
import { formatMoney, normalizeCurrency } from "./money";
import { normalizeText } from "./normalize";

export interface AnalyticsFilters {
  range?: string;
  startDate?: string | null;
  endDate?: string | null;
  vendor?: string | null;
  poStatus?: string | null;
  invoiceStatus?: string | null;
  paymentStatus?: string | null;
  extractionMethod?: string | null;
  discrepancyCategory?: string | null;
}

function getDateWindow(filters: AnalyticsFilters): { start: Date | null; end: Date | null } {
  const now = new Date();
  const range = filters.range || "all";

  if (range === "this_month") {
    return {
      start: new Date(now.getFullYear(), now.getMonth(), 1),
      end: new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999),
    };
  }
  if (range === "last_month") {
    return {
      start: new Date(now.getFullYear(), now.getMonth() - 1, 1),
      end: new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999),
    };
  }
  if (range === "this_quarter") {
    const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
    return {
      start: new Date(now.getFullYear(), qStartMonth, 1),
      end: new Date(now.getFullYear(), qStartMonth + 3, 0, 23, 59, 59, 999),
    };
  }
  if (range === "this_fy") {
    // Indian Financial Year: April 1 - March 31
    const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    return {
      start: new Date(fyYear, 3, 1),
      end: new Date(fyYear + 1, 2, 31, 23, 59, 59, 999),
    };
  }
  if (range === "custom") {
    return {
      start: filters.startDate ? new Date(filters.startDate) : null,
      end: filters.endDate ? new Date(`${filters.endDate}T23:59:59.999Z`) : null,
    };
  }
  return { start: null, end: null };
}

function toInr(
  amount: number | null | undefined,
  currency: string | null | undefined,
  storedNormalizedInr: number | null | undefined,
  inrToQuoteRates: Record<string, number>,
  missingCurrencies: Set<string>
): number {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return 0;
  const code = normalizeCurrency(currency || "INR");
  if (code === "INR") return new Decimal(amount).toDecimalPlaces(2).toNumber();
  if (typeof storedNormalizedInr === "number" && Number.isFinite(storedNormalizedInr)) {
    return new Decimal(storedNormalizedInr).toDecimalPlaces(2).toNumber();
  }
  // inrToQuoteRates[code] = how many units of `code` per 1 INR -> so 1 `code` = 1 / rate INR
  const quotePerInr = inrToQuoteRates[code];
  if (quotePerInr && quotePerInr > 0) {
    return convertAmountDecimal(amount, 1 / quotePerInr);
  }
  missingCurrencies.add(code);
  return 0;
}

export async function computeBusinessAnalytics(filters: AnalyticsFilters = {}) {
  const [allInvoicesRaw, allPOsRaw, allVendorsRaw, refRates] = await Promise.all([
    Invoice.find({}, { sourceFileData: 0, preprocessedImageData: 0, extractedText: 0 })
      .sort({ createdAt: -1 })
      .lean(),
    PurchaseOrder.find({}, { extractedText: 0, extractedJson: 0 })
      .sort({ createdAt: -1 })
      .lean(),
    Vendor.find({}).lean(),
    getAllReferenceRates("INR"),
  ]);

  const { start, end } = getDateWindow(filters);
  const missingRateCurrencies = new Set<string>();
  const now = new Date();
  const todayMs = new Date(now.toISOString().slice(0, 10)).getTime();

  const vendorApprovalMap = new Map<string, boolean>();
  for (const v of allVendorsRaw) {
    vendorApprovalMap.set(v.normalizedName || normalizeText(v.vendorName), Boolean(v.approved));
  }

  // Filter invoices
  const filteredInvoices = allInvoicesRaw.filter((inv) => {
    const createdAt = (inv as { createdAt?: Date | string }).createdAt;
    const docDate = inv.invoiceDate ? new Date(inv.invoiceDate) : new Date(createdAt || now);
    if (start && docDate < start) return false;
    if (end && docDate > end) return false;
    if (
      filters.vendor &&
      filters.vendor !== "all" &&
      normalizeText(inv.vendorName) !== normalizeText(filters.vendor)
    ) {
      return false;
    }
    if (filters.invoiceStatus && filters.invoiceStatus !== "all") {
      if (inv.decision !== filters.invoiceStatus) return false;
    }
    if (filters.paymentStatus && filters.paymentStatus !== "all") {
      const pStatus = inv.paymentStatus || "Unpaid";
      if (pStatus !== filters.paymentStatus) return false;
    }
    if (filters.extractionMethod && filters.extractionMethod !== "all") {
      const eng = inv.extractionEngine || (inv.ocrApplied ? "tesseract" : "text_groq");
      if (eng !== filters.extractionMethod) return false;
    }
    if (filters.discrepancyCategory && filters.discrepancyCategory !== "all") {
      const hasCat = (inv.discrepancies || []).some(
        (d: { field?: string }) => d.field === filters.discrepancyCategory
      );
      if (!hasCat) return false;
    }
    return true;
  });

  // Filter POs
  const filteredPOs = allPOsRaw.filter((po) => {
    const createdAt = (po as { createdAt?: Date | string }).createdAt;
    const docDate = po.poDate ? new Date(po.poDate) : new Date(createdAt || now);
    if (start && docDate < start) return false;
    if (end && docDate > end) return false;
    if (
      filters.vendor &&
      filters.vendor !== "all" &&
      normalizeText(po.vendorName) !== normalizeText(filters.vendor)
    ) {
      return false;
    }
    if (filters.poStatus && filters.poStatus !== "all") {
      if (po.status !== filters.poStatus) return false;
    }
    return true;
  });

  // PO Aggregates (in INR)
  let totalPOValueInr = 0;
  let remainingUninvoicedPOValueInr = 0;
  let openPOs = 0;
  let partiallyInvoicedPOs = 0;
  let fullyInvoicedPOs = 0;
  let posWithoutInvoices = 0;
  let overInvoicedPOs = 0;

  let orderedQuantityTotal = 0;
  let deliveredQuantityTotal = 0;
  let pendingDeliveriesCount = 0;
  let partiallyFulfilledOrdersCount = 0;
  let completedDeliveriesCount = 0;
  let fulfillmentUnavailableCount = 0;

  for (const po of filteredPOs) {
    const poCurr = po.currency || "INR";
    const poTotalInr = toInr(
      po.totalAmount,
      poCurr,
      po.normalizedTotalAmount,
      refRates.rates,
      missingRateCurrencies
    );
    const ratio = po.totalAmount > 0 ? poTotalInr / po.totalAmount : 1;
    const poRemainingInr = new Decimal(Math.max(0, (po.remainingAmount ?? po.totalAmount - (po.invoicedAmount || 0)) * ratio))
      .toDecimalPlaces(2)
      .toNumber();

    totalPOValueInr += poTotalInr;
    remainingUninvoicedPOValueInr += poRemainingInr;

    if (po.status === "Open") {
      openPOs++;
      if ((po.invoicedAmount || 0) <= 0) posWithoutInvoices++;
    } else if (po.status === "Partially Invoiced") {
      partiallyInvoicedPOs++;
    } else if (po.status === "Fully Invoiced") {
      fullyInvoicedPOs++;
    }
    if ((po.invoicedAmount || 0) > po.totalAmount) overInvoicedPOs++;

    let hasDelivery = false;
    let allDelivered = true;
    let anyDelivered = false;
    for (const item of po.items || []) {
      orderedQuantityTotal += item.orderedQuantity || 0;
      if (item.deliveredQuantity !== null && item.deliveredQuantity !== undefined) {
        hasDelivery = true;
        deliveredQuantityTotal += item.deliveredQuantity;
        if (item.deliveredQuantity > 0) anyDelivered = true;
        if (item.deliveredQuantity < (item.orderedQuantity || 0)) allDelivered = false;
      }
    }
    if (!hasDelivery) {
      fulfillmentUnavailableCount++;
    } else if (allDelivered) {
      completedDeliveriesCount++;
    } else if (anyDelivered) {
      partiallyFulfilledOrdersCount++;
    } else {
      pendingDeliveriesCount++;
    }
  }

  // Invoice, Payment, Aging, Risk, Operational Efficiency, and Vendor Aggregates
  let totalInvoiceValueProcessedInr = 0;
  let totalApprovedValueInr = 0;
  let totalPaidValueInr = 0;
  let totalUnpaidApprovedValueInr = 0;
  let totalOverdueValueInr = 0;
  let totalPendingReviewValueInr = 0;
  let totalRejectedValueInr = 0;
  let upcomingPaymentsValueInr = 0;
  let upcomingPaymentsCount = 0;

  let fullyPaidCount = 0;
  let partiallyPaidCount = 0;
  let unpaidApprovedCount = 0;
  let overdueCount = 0;

  // Risk & Cost Prevention (mutually exclusive per invoice to prevent double counting!)
  let duplicateInvoiceValueInr = 0;
  let overInvoicingExcessInr = 0;
  let priceCalcDiscrepancyValueInr = 0;
  let unapprovedVendorValueInr = 0;
  let currencyDiscrepancyExposureInr = 0;
  let otherReviewExposureInr = 0;
  let confirmedSavingsInr = 0;

  // Operational Efficiency
  let approvedCount = 0;
  let autoApprovedCount = 0;
  let needsReviewCount = 0;
  let rejectedCount = 0;
  let unmatchedCount = 0;
  let failedExtractionCount = 0;
  let textGroqCount = 0;
  let geminiCount = 0;
  let qwenVisionCount = 0;
  let tesseractCount = 0;
  let hybridPdfCount = 0;
  let technicalFallbackCount = 0;
  let humanCorrectionCount = 0;
  let duplicateDetectedCount = 0;
  let resolvedDiscrepanciesCount = 0;
  const durations: number[] = [];

  const agingBuckets: Record<
    string,
    { label: string; count: number; amountInr: number; invoiceIds: string[] }
  > = {
    not_due: { label: "Not Yet Due", count: 0, amountInr: 0, invoiceIds: [] },
    overdue_1_30: { label: "Overdue 1–30 Days", count: 0, amountInr: 0, invoiceIds: [] },
    overdue_31_60: { label: "Overdue 31–60 Days", count: 0, amountInr: 0, invoiceIds: [] },
    overdue_61_90: { label: "Overdue 61–90 Days", count: 0, amountInr: 0, invoiceIds: [] },
    overdue_90_plus: { label: "Overdue >90 Days", count: 0, amountInr: 0, invoiceIds: [] },
    due_date_unavailable: {
      label: "Due Date Unavailable",
      count: 0,
      amountInr: 0,
      invoiceIds: [],
    },
  };

  const monthlyMap = new Map<
    string,
    { month: string; invoicedInr: number; approvedInr: number; paidInr: number; outstandingInr: number }
  >();
  const discrepancyReasonCounts = new Map<string, { reason: string; count: number; amountInr: number }>();

  interface VendorInsightAccum {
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
  }

  const vendorMap = new Map<string, VendorInsightAccum>();
  const getVendorBucket = (name: string | null | undefined, id?: string | null) => {
    const label = name?.trim() || "Unknown Vendor";
    const key = normalizeText(label) || "unknown";
    let bucket = vendorMap.get(key);
    if (!bucket) {
      bucket = {
        vendorName: label,
        vendorId: id || null,
        approvedStatus: vendorApprovalMap.has(key) ? vendorApprovalMap.get(key)! : null,
        totalPOs: 0,
        totalInvoices: 0,
        approvedValueInr: 0,
        paidValueInr: 0,
        outstandingValueInr: 0,
        overdueValueInr: 0,
        remainingPOValueInr: 0,
        rejectedCount: 0,
        needsReviewCount: 0,
        discrepancyCount: 0,
        potentialOverInvoicingInr: 0,
        exposureInr: 0,
      };
      vendorMap.set(key, bucket);
    }
    return bucket;
  };

  for (const po of filteredPOs) {
    const vb = getVendorBucket(po.vendorName, po.vendorId);
    vb.totalPOs++;
    const poTotalInr = toInr(
      po.totalAmount,
      po.currency,
      po.normalizedTotalAmount,
      refRates.rates,
      missingRateCurrencies
    );
    const ratio = po.totalAmount > 0 ? poTotalInr / po.totalAmount : 1;
    vb.remainingPOValueInr += Number(
      (Math.max(0, po.remainingAmount ?? po.totalAmount - (po.invoicedAmount || 0)) * ratio).toFixed(2)
    );
  }

  const overdueInvoicesList: Array<{
    _id: string;
    invoiceNumber: string | null;
    vendorName: string | null;
    dueDate: string | null;
    daysOverdue: number;
    outstandingInr: number;
  }> = [];

  for (const inv of filteredInvoices) {
    const invCurr = inv.originalCurrency || inv.currency || "INR";
    const invTotalInr = toInr(
      inv.totalAmount,
      invCurr,
      inv.normalizedTotalAmount,
      refRates.rates,
      missingRateCurrencies
    );
    const fxScale = inv.totalAmount && inv.totalAmount > 0 ? invTotalInr / inv.totalAmount : 1;

    totalInvoiceValueProcessedInr += invTotalInr;

    const vb = getVendorBucket(inv.vendorName, inv.vendorId);
    vb.totalInvoices++;

    // Extraction & processing efficiency counts
    const eng = inv.extractionEngine || (inv.ocrApplied ? "tesseract" : "text_groq");
    if (eng === "text_groq") textGroqCount++;
    else if (eng === "gemini") geminiCount++;
    else if (eng === "qwen_vision") qwenVisionCount++;
    else if (eng === "tesseract") tesseractCount++;
    else if (eng === "hybrid_pdf") hybridPdfCount++;

    if (inv.fallbackTriggered) technicalFallbackCount++;
    if (inv.extractionStatus === "Processing Failed") failedExtractionCount++;
    if ((inv.correctionHistory || []).length > 0 || inv.manualReviewCompleted) {
      humanCorrectionCount++;
      if (inv.decision === "APPROVED" && (inv.discrepancies || []).length === 0) {
        resolvedDiscrepanciesCount++;
      }
    }
    if (typeof inv.processingDurationMs === "number" && inv.processingDurationMs > 0) {
      durations.push(inv.processingDurationMs);
    }
    if (!inv.purchaseOrder) unmatchedCount++;

    // Monthly buckets
    const mCreatedAt = (inv as { createdAt?: Date | string }).createdAt;
    const mDate = inv.invoiceDate ? new Date(inv.invoiceDate) : new Date(mCreatedAt || now);
    const monthKey = `${mDate.getFullYear()}-${String(mDate.getMonth() + 1).padStart(2, "0")}`;
    const mBucket = monthlyMap.get(monthKey) || {
      month: monthKey,
      invoicedInr: 0,
      approvedInr: 0,
      paidInr: 0,
      outstandingInr: 0,
    };
    mBucket.invoicedInr = Number((mBucket.invoicedInr + invTotalInr).toFixed(2));

    if (inv.decision === "APPROVED") {
      approvedCount++;
      if (!inv.manualReviewCompleted) autoApprovedCount++;
      totalApprovedValueInr += invTotalInr;
      mBucket.approvedInr = Number((mBucket.approvedInr + invTotalInr).toFixed(2));

      const paidOrig = inv.totalPaidAmount || 0;
      const paidInr = new Decimal(paidOrig * fxScale).toDecimalPlaces(2).toNumber();
      const remOrig =
        inv.remainingPayableAmount !== null && inv.remainingPayableAmount !== undefined
          ? inv.remainingPayableAmount
          : Math.max(0, (inv.totalAmount || 0) - paidOrig);
      const remInr = new Decimal(Math.max(0, remOrig * fxScale)).toDecimalPlaces(2).toNumber();

      totalPaidValueInr += paidInr;
      totalUnpaidApprovedValueInr += remInr;
      mBucket.paidInr = Number((mBucket.paidInr + paidInr).toFixed(2));
      mBucket.outstandingInr = Number((mBucket.outstandingInr + remInr).toFixed(2));

      vb.approvedValueInr += invTotalInr;
      vb.paidValueInr += paidInr;
      vb.outstandingValueInr += remInr;

      if (remInr <= 0 && paidInr > 0) fullyPaidCount++;
      else if (paidInr > 0 && remInr > 0) partiallyPaidCount++;
      else if (remInr > 0) unpaidApprovedCount++;

      // Aging & Overdue analysis (only when remaining payable > 0)
      if (remInr > 0) {
        if (!inv.dueDate) {
          agingBuckets.due_date_unavailable.count++;
          agingBuckets.due_date_unavailable.amountInr += remInr;
          agingBuckets.due_date_unavailable.invoiceIds.push(String(inv._id));
        } else {
          const dueMs = new Date(new Date(inv.dueDate).toISOString().slice(0, 10)).getTime();
          const diffDays = Math.floor((todayMs - dueMs) / (1000 * 60 * 60 * 24));
          if (diffDays <= 0) {
            agingBuckets.not_due.count++;
            agingBuckets.not_due.amountInr += remInr;
            agingBuckets.not_due.invoiceIds.push(String(inv._id));
            if (diffDays >= -7) {
              upcomingPaymentsCount++;
              upcomingPaymentsValueInr += remInr;
            }
          } else {
            overdueCount++;
            totalOverdueValueInr += remInr;
            vb.overdueValueInr += remInr;
            overdueInvoicesList.push({
              _id: String(inv._id),
              invoiceNumber: inv.invoiceNumber || inv.sourceFileName,
              vendorName: inv.vendorName || null,
              dueDate: new Date(inv.dueDate).toISOString().slice(0, 10),
              daysOverdue: diffDays,
              outstandingInr: remInr,
            });
            if (diffDays <= 30) {
              agingBuckets.overdue_1_30.count++;
              agingBuckets.overdue_1_30.amountInr += remInr;
              agingBuckets.overdue_1_30.invoiceIds.push(String(inv._id));
            } else if (diffDays <= 60) {
              agingBuckets.overdue_31_60.count++;
              agingBuckets.overdue_31_60.amountInr += remInr;
              agingBuckets.overdue_31_60.invoiceIds.push(String(inv._id));
            } else if (diffDays <= 90) {
              agingBuckets.overdue_61_90.count++;
              agingBuckets.overdue_61_90.amountInr += remInr;
              agingBuckets.overdue_61_90.invoiceIds.push(String(inv._id));
            } else {
              agingBuckets.overdue_90_plus.count++;
              agingBuckets.overdue_90_plus.amountInr += remInr;
              agingBuckets.overdue_90_plus.invoiceIds.push(String(inv._id));
            }
          }
        }
      }
    } else if (inv.decision === "NEEDS_REVIEW") {
      needsReviewCount++;
      totalPendingReviewValueInr += invTotalInr;
      vb.needsReviewCount++;
    } else if (inv.decision === "REJECTED") {
      rejectedCount++;
      totalRejectedValueInr += invTotalInr;
      vb.rejectedCount++;
    }

    monthlyMap.set(monthKey, mBucket);

    // Risk & Cost Prevention (single mutually-exclusive bucket per invoice to avoid double-counting!)
    const rules = inv.validationResults || [];
    const disps = inv.discrepancies || [];
    if (disps.length > 0) {
      vb.discrepancyCount += disps.length;
      for (const d of disps) {
        const key = d.field || "other";
        const prev = discrepancyReasonCounts.get(key) || { reason: key, count: 0, amountInr: 0 };
        prev.count++;
        discrepancyReasonCounts.set(key, prev);
      }
    }

    const isDup = rules.some(
      (r: { ruleId: string; status: string }) =>
        r.ruleId === "duplicate_detection" && (r.status === "Failed" || r.status === "Warning")
    );
    const overDisp = disps.find(
      (d: { field: string }) => d.field === "cumulativeInvoicedAmount"
    );
    const unapprovedRule = rules.some(
      (r: { ruleId: string; status: string }) =>
        r.ruleId === "vendor_approval" && r.status === "Failed"
    );
    const currDisp = disps.find((d: { field: string }) => d.field === "currency");
    const priceOrTotalDisp = disps.find(
      (d: { field: string }) => d.field === "totalAmount" || d.field === "unitPrice"
    );

    if (isDup) {
      duplicateDetectedCount++;
      duplicateInvoiceValueInr += invTotalInr;
      vb.exposureInr += invTotalInr;
      if (inv.decision === "REJECTED") confirmedSavingsInr += invTotalInr;
    } else if (overDisp) {
      // Only count the EXCESS over remaining PO balance (e.g. ₹5,000, NOT full ₹30,000!)
      const expNum = Number(overDisp.expected ?? 0);
      const actNum = Number(overDisp.actual ?? 0);
      const excessOrig = Math.max(0, actNum - expNum);
      const excessInr = new Decimal(excessOrig * fxScale).toDecimalPlaces(2).toNumber();
      overInvoicingExcessInr += excessInr;
      vb.potentialOverInvoicingInr += excessInr;
      vb.exposureInr += excessInr;
      if (inv.decision === "REJECTED") confirmedSavingsInr += excessInr;
    } else if (unapprovedRule) {
      unapprovedVendorValueInr += invTotalInr;
      vb.exposureInr += invTotalInr;
    } else if (currDisp) {
      currencyDiscrepancyExposureInr += invTotalInr;
      vb.exposureInr += invTotalInr;
    } else if (priceOrTotalDisp && inv.decision !== "APPROVED") {
      const expNum = Number(priceOrTotalDisp.expected ?? 0);
      const actNum = Number(priceOrTotalDisp.actual ?? 0);
      const diffInr =
        expNum > 0 && actNum > 0
          ? new Decimal(Math.abs(actNum - expNum) * fxScale).toDecimalPlaces(2).toNumber()
          : invTotalInr;
      priceCalcDiscrepancyValueInr += diffInr;
      vb.exposureInr += diffInr;
    } else if (inv.decision === "NEEDS_REVIEW") {
      otherReviewExposureInr += invTotalInr;
      vb.exposureInr += invTotalInr;
    }
  }

  const totalPotentialExposureInr = Number(
    (
      duplicateInvoiceValueInr +
      overInvoicingExcessInr +
      priceCalcDiscrepancyValueInr +
      unapprovedVendorValueInr +
      currencyDiscrepancyExposureInr +
      otherReviewExposureInr
    ).toFixed(2)
  );

  const totalInvoicesCount = filteredInvoices.length;
  const avgProcessingDurationMs =
    durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : null;

  // Deterministic Business Insights (Section 5.4)
  const insights: string[] = [];
  if (totalUnpaidApprovedValueInr > 0) {
    insights.push(
      `${formatMoney(totalUnpaidApprovedValueInr, "INR")} remains outstanding across ${unpaidApprovedCount + partiallyPaidCount} approved invoice(s).`
    );
  }
  if (overdueCount > 0) {
    insights.push(
      `${overdueCount} approved invoice(s) worth ${formatMoney(totalOverdueValueInr, "INR")} are overdue.`
    );
  }
  if (openPOs + partiallyInvoicedPOs > 0) {
    insights.push(
      `${openPOs + partiallyInvoicedPOs} purchase order(s) have not been fully invoiced (${formatMoney(remainingUninvoicedPOValueInr, "INR")} remaining).`
    );
  }
  if (needsReviewCount > 0) {
    insights.push(
      `${needsReviewCount} invoice(s) worth ${formatMoney(totalPendingReviewValueInr, "INR")} require manual verification before approval.`
    );
  }
  if (overInvoicingExcessInr > 0) {
    insights.push(
      `Potential over-invoicing of ${formatMoney(overInvoicingExcessInr, "INR")} above PO limits has been flagged.`
    );
  }
  if (duplicateDetectedCount > 0) {
    insights.push(
      `${duplicateDetectedCount} duplicate invoice submission(s) worth ${formatMoney(duplicateInvoiceValueInr, "INR")} were blocked from double-counting.`
    );
  }
  const frequentDiscrepancyVendor = Array.from(vendorMap.values())
    .filter((v) => v.discrepancyCount >= 2)
    .sort((a, b) => b.discrepancyCount - a.discrepancyCount)[0];
  if (frequentDiscrepancyVendor) {
    insights.push(
      `${frequentDiscrepancyVendor.vendorName} has submitted invoices with ${frequentDiscrepancyVendor.discrepancyCount} recorded discrepancies.`
    );
  }
  if (upcomingPaymentsCount > 0) {
    insights.push(
      `${upcomingPaymentsCount} payment obligation(s) totaling ${formatMoney(upcomingPaymentsValueInr, "INR")} are due within 7 days.`
    );
  }
  if (insights.length === 0 && totalInvoicesCount === 0 && filteredPOs.length === 0) {
    insights.push("No procurement or invoice records found for the selected filter criteria.");
  }

  // Prioritized Action Required Queue (Section 5.5)
  const actionRequired: Array<{
    id: string;
    priority: "HIGH" | "MEDIUM" | "LOW";
    category: string;
    title: string;
    detail: string;
    amountInr: number | null;
    href: string;
    recommendedAction: string;
  }> = [];

  for (const od of overdueInvoicesList.sort((a, b) => b.daysOverdue - a.daysOverdue).slice(0, 5)) {
    actionRequired.push({
      id: `overdue-${od._id}`,
      priority: od.daysOverdue > 30 ? "HIGH" : "MEDIUM",
      category: "Overdue Payment",
      title: `${od.invoiceNumber} (${od.vendorName || "Vendor"}) is ${od.daysOverdue} days overdue`,
      detail: `Due date was ${od.dueDate}.`,
      amountInr: od.outstandingInr,
      href: `/invoice/${od._id}`,
      recommendedAction: "Schedule payment or record payment details on the invoice page.",
    });
  }

  for (const inv of filteredInvoices
    .filter((i) => i.decision === "NEEDS_REVIEW" || i.extractionStatus === "Processing Failed")
    .slice(0, 8)) {
    const invInr = toInr(
      inv.totalAmount,
      inv.originalCurrency || inv.currency || "INR",
      inv.normalizedTotalAmount,
      refRates.rates,
      missingRateCurrencies
    );
    actionRequired.push({
      id: `review-${inv._id}`,
      priority: inv.extractionStatus === "Processing Failed" || invInr >= 25000 ? "HIGH" : "MEDIUM",
      category:
        inv.extractionStatus === "Processing Failed" ? "Extraction Failed" : "Manual Review",
      title: `${inv.invoiceNumber || inv.sourceFileName} (${inv.vendorName || "Unknown Vendor"})`,
      detail: inv.decisionExplanation,
      amountInr: invInr || null,
      href: `/invoice/${inv._id}`,
      recommendedAction: inv.recommendedAction || "Inspect and verify fields.",
    });
  }

  for (const v of Array.from(vendorMap.values()).filter((x) => x.approvedStatus === null).slice(0, 3)) {
    actionRequired.push({
      id: `vendor-${v.vendorName}`,
      priority: "LOW",
      category: "Unregistered Vendor",
      title: `${v.vendorName} is not registered in Vendors`,
      detail: `${v.totalInvoices} invoice(s) and ${v.totalPOs} PO(s) reference this supplier.`,
      amountInr: null,
      href: "/vendors",
      recommendedAction: "Review supplier details and add to Vendors directory if legitimate.",
    });
  }

  const priorityRank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  actionRequired.sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority]);

  return {
    baseCurrency: "INR",
    exchangeRates: refRates,
    missingRateCurrencies: Array.from(missingRateCurrencies),
    financialOverview: {
      totalPOValueInr: Number(totalPOValueInr.toFixed(2)),
      totalInvoicedValueInr: Number(totalInvoiceValueProcessedInr.toFixed(2)),
      totalApprovedValueInr: Number(totalApprovedValueInr.toFixed(2)),
      totalPaidValueInr: Number(totalPaidValueInr.toFixed(2)),
      totalOutstandingPayableInr: Number(totalUnpaidApprovedValueInr.toFixed(2)),
      totalOverduePayableInr: Number(totalOverdueValueInr.toFixed(2)),
      remainingUninvoicedPOValueInr: Number(remainingUninvoicedPOValueInr.toFixed(2)),
      amountPendingApprovalInr: Number(totalPendingReviewValueInr.toFixed(2)),
      totalRejectedValueInr: Number(totalRejectedValueInr.toFixed(2)),
      totalPotentialExposureInr,
    },
    paymentOverview: {
      fullyPaidCount,
      partiallyPaidCount,
      unpaidApprovedCount,
      overdueCount,
      upcomingPaymentsCount,
      upcomingPaymentsValueInr: Number(upcomingPaymentsValueInr.toFixed(2)),
    },
    pendingWork: {
      openPOs,
      partiallyInvoicedPOs,
      fullyInvoicedPOs,
      posWithoutInvoices,
      overInvoicedPOs,
      unmatchedInvoices: unmatchedCount,
      needsReviewInvoices: needsReviewCount,
      failedExtractionInvoices: failedExtractionCount,
      unregisteredVendorsCount: Array.from(vendorMap.values()).filter(
        (v) => v.approvedStatus === null
      ).length,
      fulfillment: {
        orderedQuantityTotal,
        deliveredQuantityTotal,
        remainingDeliveryQuantity: Math.max(0, orderedQuantityTotal - deliveredQuantityTotal),
        pendingDeliveriesCount,
        partiallyFulfilledOrdersCount,
        completedDeliveriesCount,
        fulfillmentUnavailableCount,
      },
    },
    riskAndPrevention: {
      potentialOverpaymentsFlaggedInr: Number(
        (overInvoicingExcessInr + priceCalcDiscrepancyValueInr).toFixed(2)
      ),
      duplicateInvoiceValueDetectedInr: Number(duplicateInvoiceValueInr.toFixed(2)),
      overInvoicingAmountDetectedInr: Number(overInvoicingExcessInr.toFixed(2)),
      priceAndCalcDiscrepanciesInr: Number(priceCalcDiscrepancyValueInr.toFixed(2)),
      unapprovedVendorInvoiceValueInr: Number(unapprovedVendorValueInr.toFixed(2)),
      currencyDiscrepancyExposureInr: Number(currencyDiscrepancyExposureInr.toFixed(2)),
      otherReviewExposureInr: Number(otherReviewExposureInr.toFixed(2)),
      totalFinancialExposureInr: totalPotentialExposureInr,
      confirmedFinancialSavingsInr: Number(confirmedSavingsInr.toFixed(2)),
    },
    operationalEfficiency: {
      totalInvoicesProcessed: totalInvoicesCount,
      approvedCount,
      autoApprovedCount,
      needsReviewCount,
      rejectedCount,
      automaticApprovalRate:
        totalInvoicesCount > 0
          ? Number(((autoApprovedCount / totalInvoicesCount) * 100).toFixed(1))
          : 0,
      manualReviewRate:
        totalInvoicesCount > 0
          ? Number(((needsReviewCount / totalInvoicesCount) * 100).toFixed(1))
          : 0,
      rejectionRate:
        totalInvoicesCount > 0
          ? Number(((rejectedCount / totalInvoicesCount) * 100).toFixed(1))
          : 0,
      avgProcessingDurationMs,
      extractionMethodCounts: {
        textGroq: textGroqCount,
        gemini: geminiCount,
        qwenVision: qwenVisionCount,
        tesseract: tesseractCount,
        hybridPdf: hybridPdfCount,
      },
      technicalFallbackCount,
      humanCorrectionCount,
      duplicateDetectedCount,
      resolvedDiscrepanciesCount,
      failedExtractionCount,
    },
    paymentAging: Object.entries(agingBuckets).map(([key, b]) => ({
      key,
      label: b.label,
      count: b.count,
      amountInr: Number(b.amountInr.toFixed(2)),
      invoiceIds: b.invoiceIds,
    })),
    vendorInsights: Array.from(vendorMap.values()).sort(
      (a, b) => b.exposureInr + b.outstandingValueInr - (a.exposureInr + a.outstandingValueInr)
    ),
    charts: {
      decisionBreakdown: [
        { name: "Approved", valueInr: Number(totalApprovedValueInr.toFixed(2)), count: approvedCount },
        { name: "Needs Review", valueInr: Number(totalPendingReviewValueInr.toFixed(2)), count: needsReviewCount },
        { name: "Rejected", valueInr: Number(totalRejectedValueInr.toFixed(2)), count: rejectedCount },
      ],
      paidVsOutstanding: [
        { name: "Paid", valueInr: Number(totalPaidValueInr.toFixed(2)) },
        { name: "Outstanding", valueInr: Number(totalUnpaidApprovedValueInr.toFixed(2)) },
      ],
      monthlyTrends: Array.from(monthlyMap.values()).sort((a, b) =>
        a.month.localeCompare(b.month)
      ),
      discrepancyReasons: Array.from(discrepancyReasonCounts.values()).sort(
        (a, b) => b.count - a.count
      ),
      extractionMethods: [
        { name: "Text + Groq", count: textGroqCount },
        { name: "Gemini Vision", count: geminiCount },
        { name: "Qwen Vision", count: qwenVisionCount },
        { name: "Tesseract OCR", count: tesseractCount },
        { name: "Hybrid PDF", count: hybridPdfCount },
      ].filter((x) => x.count > 0),
    },
    insights,
    actionRequired: actionRequired.slice(0, 12),
    recentActivity: filteredInvoices.slice(0, 10),
    poSummaryList: filteredPOs.slice(0, 12),
    availableVendors: Array.from(
      new Set([
        ...allVendorsRaw.map((v) => v.vendorName),
        ...allInvoicesRaw.map((i) => i.vendorName).filter(Boolean),
        ...allPOsRaw.map((p) => p.vendorName).filter(Boolean),
      ])
    ).sort(),
  };
}
