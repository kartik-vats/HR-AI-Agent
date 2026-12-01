import Decimal from "decimal.js";
import {
  DiscrepancyItem,
  ExtractedInvoiceData,
  ExtractionFieldConflict,
  ExtractionFieldUncertainty,
  ValidationResultItem,
} from "../types/domain";
import { POComparable, POMatchOutcome, vendorsMatch } from "./matching";
import {
  formatMoney,
  fromMinor,
  isWithinToleranceMinor,
  normalizeCurrency,
  toMinor,
} from "./money";
import { normalizeCode, tokenOverlapScore } from "./normalize";

export interface VendorRecord {
  _id?: string;
  vendorId: string;
  vendorName: string;
  normalizedName: string;
  gstin?: string | null;
  approved: boolean;
}

export interface ExistingInvoiceSummary {
  _id: string;
  invoiceNumber?: string | null;
  vendorId?: string | null;
  vendorName?: string | null;
  vendorNormalizedName?: string;
  vendorGSTIN?: string | null;
  totalMinor?: number;
  totalAmount?: number | null;
  documentHash?: string | null;
  contentFingerprint?: string | null;
  decision?: string;
  sourceFileName?: string;
}

export interface CrossCurrencyContext {
  invoiceCurrency: string;
  poCurrency: string;
  rateToPoCurrency: number | null;
  effectiveDate: string | null;
  provider: string | null;
  isStale: boolean;
  rateUnavailable: boolean;
}

export interface ValidationContext {
  invoiceId?: string;
  extracted: ExtractedInvoiceData;
  documentHash: string;
  contentFingerprint: string;
  ocrApplied: boolean;
  ocrConfidence: number | null;
  ocrConfidenceThreshold?: number;
  extractedTextLength: number;
  vendorRecord: VendorRecord | null;
  requireVendorApproval?: boolean;
  existingInvoices: ExistingInvoiceSummary[];
  matchOutcome: POMatchOutcome;
  tolerancePercent: number;
  priorDeductedMinorOnMatchedPo: number;
  extractionUncertainties?: ExtractionFieldUncertainty[];
  extractionConflicts?: ExtractionFieldConflict[];
  extractionReviewReasons?: string[];
  manualReviewCompleted?: boolean;
  crossCurrency?: CrossCurrencyContext | null;
}

export interface ValidationEvaluation {
  results: ValidationResultItem[];
  discrepancies: DiscrepancyItem[];
  convertedTotalInPoCurrency: number | null;
  convertedTotalMinorInPoCurrency: number | null;
  flags: {
    confirmedDuplicate: boolean;
    suspiciousDuplicate: boolean;
    unapprovedVendor: boolean;
    unregisteredVendor: boolean;
    confirmedVendorMismatch: boolean;
    cumulativeOverInvoicing: boolean;
    missingCriticalInfo: boolean;
    missingCurrency: boolean;
    unclearOcr: boolean;
    extractionUncertainty: boolean;
    exchangeRateUnavailable: boolean;
    poMissingOrAmbiguous: boolean;
    significantDiscrepancy: boolean;
  };
}

export function evaluateInvoiceValidations(ctx: ValidationContext): ValidationEvaluation {
  const {
    invoiceId,
    extracted,
    documentHash,
    contentFingerprint,
    ocrApplied,
    ocrConfidence,
    ocrConfidenceThreshold = 80,
    extractedTextLength,
    vendorRecord,
    requireVendorApproval = false,
    existingInvoices,
    matchOutcome,
    tolerancePercent,
    priorDeductedMinorOnMatchedPo,
    extractionUncertainties = [],
    extractionConflicts = [],
    extractionReviewReasons = [],
    manualReviewCompleted = false,
    crossCurrency = null,
  } = ctx;

  const results: ValidationResultItem[] = [];
  const discrepancies: DiscrepancyItem[] = [];

  const flags = {
    confirmedDuplicate: false,
    suspiciousDuplicate: false,
    unapprovedVendor: false,
    unregisteredVendor: false,
    confirmedVendorMismatch: false,
    cumulativeOverInvoicing: false,
    missingCriticalInfo: false,
    missingCurrency: false,
    unclearOcr: false,
    extractionUncertainty: false,
    exchangeRateUnavailable: false,
    poMissingOrAmbiguous: false,
    significantDiscrepancy: false,
  };

  const invCurrency = extracted.currency ? normalizeCurrency(extracted.currency) : null;
  const displayCurrency = invCurrency || matchOutcome.matchedPo?.currency || "INR";
  const invTotalMinor = toMinor(extracted.totalAmount ?? 0, displayCurrency);

  // 0. Extraction Reliability & Uncertainty Check (unless human completed manual review)
  const hasExtractionIssues =
    !manualReviewCompleted &&
    (extractionUncertainties.length > 0 ||
      extractionConflicts.length > 0 ||
      extractionReviewReasons.length > 0);

  if (hasExtractionIssues) {
    flags.extractionUncertainty = true;
    const summaryParts: string[] = [];
    if (extractionConflicts.length > 0) {
      summaryParts.push(
        `Conflicting fields across engines: ${extractionConflicts.map((c) => c.field).join(", ")}`
      );
    }
    if (extractionUncertainties.length > 0) {
      summaryParts.push(
        `Uncertain fields: ${extractionUncertainties.map((u) => u.field).join(", ")}`
      );
    }
    if (extractionReviewReasons.length > 0) {
      summaryParts.push(...extractionReviewReasons);
    }
    results.push({
      ruleId: "extraction_reliability",
      ruleName: "Extraction Reliability & Uncertainty Check",
      status: "Failed",
      message: summaryParts.join(" | "),
      expected: "Reliable extraction without unresolved uncertainty",
      actual: "Manual verification required",
    });
  } else {
    results.push({
      ruleId: "extraction_reliability",
      ruleName: "Extraction Reliability & Uncertainty Check",
      status: "Passed",
      message: manualReviewCompleted
        ? "Extraction fields manually verified by reviewer."
        : "Document extraction completed without unresolved field uncertainty.",
      expected: "Reliable extraction",
      actual: manualReviewCompleted ? "Manually Verified" : "Verified",
    });
  }

  // 1. Vendor Approval Check
  if (!extracted.vendorName && !extracted.vendorId) {
    results.push({
      ruleId: "vendor_approval",
      ruleName: "Vendor Approval Check",
      status: "Failed",
      message: "Vendor identity could not be extracted from the invoice.",
      expected: "Valid vendor identity",
      actual: "Missing vendor details",
    });
  } else if (!vendorRecord) {
    flags.unregisteredVendor = true;
    if (requireVendorApproval) {
      flags.unapprovedVendor = true;
      results.push({
        ruleId: "vendor_approval",
        ruleName: "Vendor Approval Check",
        status: "Failed",
        message: `Vendor "${extracted.vendorName || extracted.vendorId}" is not registered in Approved Vendors (strict vendor pre-approval enabled).`,
        expected: "Registered & approved vendor",
        actual: "Unregistered",
      });
      discrepancies.push({
        field: "vendorApproval",
        expected: "Approved vendor",
        actual: extracted.vendorName || extracted.vendorId,
        reason: "Vendor is not registered in the approved vendors list.",
        severity: "critical",
      });
    } else {
      results.push({
        ruleId: "vendor_approval",
        ruleName: "Vendor Approval Check",
        status: "Passed",
        message: `Vendor "${extracted.vendorName || extracted.vendorId}" is not pre-registered; allowed because strict vendor pre-approval is disabled in Settings.`,
        expected: "Not blacklisted",
        actual: "Unregistered (allowed)",
      });
    }
  } else if (!vendorRecord.approved) {
    flags.unapprovedVendor = true;
    results.push({
      ruleId: "vendor_approval",
      ruleName: "Vendor Approval Check",
      status: "Failed",
      message: `Vendor "${vendorRecord.vendorName}" (${vendorRecord.vendorId}) is explicitly marked as Unapproved.`,
      expected: "Approved = true",
      actual: "Approved = false",
    });
    discrepancies.push({
      field: "vendorApproval",
      expected: "Approved",
      actual: "Unapproved",
      reason: `Vendor "${vendorRecord.vendorName}" is marked unapproved.`,
      severity: "critical",
    });
  } else {
    results.push({
      ruleId: "vendor_approval",
      ruleName: "Vendor Approval Check",
      status: "Passed",
      message: `Vendor "${vendorRecord.vendorName}" (${vendorRecord.vendorId}) is approved.`,
      expected: "Approved",
      actual: "Approved",
    });
  }

  // 2. Duplicate Invoice Detection
  const others = existingInvoices.filter((e) => !invoiceId || String(e._id) !== String(invoiceId));
  const invNumNorm = normalizeCode(extracted.invoiceNumber);

  const confirmedDup = invNumNorm
    ? others.find((other) => {
        if (normalizeCode(other.invoiceNumber) !== invNumNorm) return false;
        return vendorsMatch(
          {
            vendorId: extracted.vendorId,
            vendorName: extracted.vendorName,
            vendorGSTIN: extracted.vendorGSTIN,
          },
          {
            vendorId: other.vendorId,
            vendorName: other.vendorName,
            vendorGSTIN: other.vendorGSTIN,
          }
        );
      })
    : undefined;

  const hashDup = others.find(
    (other) => documentHash && other.documentHash && other.documentHash === documentHash
  );
  const fingerprintDup = others.find(
    (other) =>
      contentFingerprint &&
      other.contentFingerprint &&
      other.contentFingerprint === contentFingerprint
  );

  if (confirmedDup) {
    flags.confirmedDuplicate = true;
    results.push({
      ruleId: "duplicate_detection",
      ruleName: "Duplicate Invoice Detection",
      status: "Failed",
      message: `Confirmed duplicate: Invoice "${extracted.invoiceNumber}" from "${extracted.vendorName}" was already processed (file: ${confirmedDup.sourceFileName || "previous upload"}, decision: ${confirmedDup.decision}).`,
      expected: "Unique invoice number per vendor",
      actual: `Duplicate of ${confirmedDup.invoiceNumber}`,
    });
    discrepancies.push({
      field: "invoiceNumber",
      expected: "Unique invoice",
      actual: extracted.invoiceNumber,
      reason: `Duplicate invoice detected for vendor "${extracted.vendorName}" (matched "${confirmedDup.sourceFileName || confirmedDup._id}").`,
      severity: "critical",
    });
  } else if (hashDup || fingerprintDup) {
    const matchRef = hashDup || fingerprintDup;
    flags.suspiciousDuplicate = true;
    results.push({
      ruleId: "duplicate_detection",
      ruleName: "Duplicate Invoice Detection",
      status: "Warning",
      message: hashDup
        ? `Suspicious duplicate: Uploaded file matches exact SHA-256 hash of prior invoice "${matchRef?.invoiceNumber || matchRef?.sourceFileName}".`
        : `Suspicious duplicate: Normalized content fingerprint matches prior invoice "${matchRef?.invoiceNumber || matchRef?.sourceFileName}".`,
      expected: "Unique document content",
      actual: `Matches ${matchRef?.invoiceNumber || matchRef?.sourceFileName}`,
    });
    discrepancies.push({
      field: "documentHash",
      expected: "Unique document",
      actual: matchRef?.sourceFileName || matchRef?.invoiceNumber || "Prior upload",
      reason: "Suspicious duplicate detected via document hash or content similarity.",
      severity: "warning",
    });
  } else {
    results.push({
      ruleId: "duplicate_detection",
      ruleName: "Duplicate Invoice Detection",
      status: "Passed",
      message: "No duplicate invoice number, document hash, or content fingerprint found.",
      expected: "No duplicate",
      actual: "Unique",
    });
  }

  // 3. Missing Critical Information & OCR Clarity Check
  const missingFields: string[] = [];
  if (!extracted.invoiceNumber) missingFields.push("invoiceNumber");
  if (!extracted.vendorName && !extracted.vendorId) missingFields.push("vendorName");
  if (extracted.totalAmount === null || extracted.totalAmount <= 0) missingFields.push("totalAmount");
  if (!invCurrency) {
    missingFields.push("currency");
    flags.missingCurrency = true;
  }
  if (!extracted.items || extracted.items.length === 0) missingFields.push("lineItems");

  if (missingFields.length > 0) {
    flags.missingCriticalInfo = true;
    results.push({
      ruleId: "critical_info",
      ruleName: "Missing Critical Information Check",
      status: "Failed",
      message: `Missing or undetermined critical fields: ${missingFields.join(", ")}.`,
      expected: "invoiceNumber, vendorName, totalAmount, currency, lineItems",
      actual: `Missing: ${missingFields.join(", ")}`,
    });
    discrepancies.push({
      field: "criticalFields",
      expected: "All critical fields present",
      actual: missingFields.join(", "),
      reason: `Critical fields missing or ambiguous: ${missingFields.join(", ")}.`,
      severity: "warning",
    });
  } else if (
    ocrApplied &&
    !manualReviewCompleted &&
    ((ocrConfidence !== null && ocrConfidence < ocrConfidenceThreshold) || extractedTextLength < 30)
  ) {
    flags.unclearOcr = true;
    results.push({
      ruleId: "critical_info",
      ruleName: "Missing Critical Information & OCR Check",
      status: "Warning",
      message: `Tesseract OCR confidence (${ocrConfidence ?? "unknown"}%) is below the configured ${ocrConfidenceThreshold}% threshold. Manual verification required.`,
      expected: `OCR >= ${ocrConfidenceThreshold}%`,
      actual: `OCR ${ocrConfidence ?? "low"}%`,
    });
  } else {
    results.push({
      ruleId: "critical_info",
      ruleName: "Missing Critical Information Check",
      status: "Passed",
      message: ocrApplied
        ? `All critical fields extracted (Tesseract OCR confidence: ${ocrConfidence ?? "N/A"}%).`
        : "All critical fields (invoice number, vendor, currency, line items, total) present.",
      expected: "All critical fields present",
      actual: "Complete",
    });
  }

  // 4. Invoice Calculation Verification (subtotal - discount + tax = total)
  if (extracted.totalAmount === null || extracted.items.length === 0) {
    results.push({
      ruleId: "invoice_calculations",
      ruleName: "Invoice Calculation Verification",
      status: "Not Applicable",
      message: "Skipped arithmetic verification because line items or total amount were missing.",
      expected: null,
      actual: null,
    });
  } else {
    const calcIssues: string[] = [];
    let sumItemTotalsMinor = 0;
    let sumItemSubtotalsMinor = 0;
    let allItemsHaveTotals = true;

    for (const item of extracted.items) {
      if (item.quantity !== null && item.unitPrice !== null) {
        const expectedLineSub = toMinor(
          item.quantity * item.unitPrice - (item.discount || 0),
          displayCurrency
        );
        sumItemSubtotalsMinor += expectedLineSub;
        const actualLineSub =
          item.subtotal !== null && item.subtotal !== undefined
            ? toMinor(item.subtotal, displayCurrency)
            : null;
        if (actualLineSub !== null && Math.abs(actualLineSub - expectedLineSub) > 2) {
          calcIssues.push(
            `Item "${item.name}": qty (${item.quantity}) × unitPrice (${item.unitPrice}) = ${fromMinor(expectedLineSub, displayCurrency)}, but line subtotal is ${item.subtotal}.`
          );
        }
        const lineTotal =
          item.totalPrice !== null && item.totalPrice !== undefined
            ? toMinor(item.totalPrice, displayCurrency)
            : expectedLineSub + toMinor(item.taxAmount ?? 0, displayCurrency);
        sumItemTotalsMinor += lineTotal;
      } else if (item.totalPrice !== null && item.totalPrice !== undefined) {
        sumItemTotalsMinor += toMinor(item.totalPrice, displayCurrency);
        sumItemSubtotalsMinor += toMinor(item.subtotal ?? item.totalPrice, displayCurrency);
      } else {
        allItemsHaveTotals = false;
      }
    }

    const subtotalMinor =
      extracted.subtotal !== null ? toMinor(extracted.subtotal, displayCurrency) : null;
    const discountMinor =
      extracted.discountAmount !== null && extracted.discountAmount !== undefined
        ? toMinor(extracted.discountAmount, displayCurrency)
        : 0;
    const taxMinor =
      extracted.taxAmount !== null ? toMinor(extracted.taxAmount, displayCurrency) : 0;

    if (subtotalMinor !== null && extracted.taxAmount !== null) {
      const expectedGrand = subtotalMinor - discountMinor + taxMinor;
      if (Math.abs(expectedGrand - invTotalMinor) > 2) {
        calcIssues.push(
          `Subtotal (${extracted.subtotal}) - Discount (${extracted.discountAmount || 0}) + Tax (${extracted.taxAmount}) = ${fromMinor(expectedGrand, displayCurrency)}, but invoice total is ${extracted.totalAmount}.`
        );
      }
    } else if (
      allItemsHaveTotals &&
      extracted.extractionMeta.taxHandling !== "embedded" &&
      extracted.taxAmount === null &&
      Math.abs(sumItemTotalsMinor - invTotalMinor) > 2 &&
      Math.abs(sumItemSubtotalsMinor - invTotalMinor) > 2
    ) {
      calcIssues.push(
        `Sum of line items (${fromMinor(sumItemTotalsMinor, displayCurrency)}) does not equal invoice total (${extracted.totalAmount}).`
      );
    }

    if (calcIssues.length > 0) {
      flags.significantDiscrepancy = true;
      results.push({
        ruleId: "invoice_calculations",
        ruleName: "Invoice Calculation Verification",
        status: "Failed",
        message: calcIssues.join(" "),
        expected: formatMoney(
          fromMinor(sumItemTotalsMinor || invTotalMinor, displayCurrency),
          displayCurrency
        ),
        actual: formatMoney(extracted.totalAmount, displayCurrency),
      });
      discrepancies.push({
        field: "invoiceCalculation",
        expected: fromMinor(sumItemTotalsMinor, displayCurrency),
        actual: extracted.totalAmount,
        reason: calcIssues.join(" "),
        severity: "warning",
      });
    } else {
      results.push({
        ruleId: "invoice_calculations",
        ruleName: "Invoice Calculation Verification",
        status: "Passed",
        message: "Line item extensions, subtotal, discount, tax, and grand total reconcile cleanly.",
        expected: formatMoney(extracted.totalAmount, displayCurrency),
        actual: formatMoney(extracted.totalAmount, displayCurrency),
      });
    }
  }

  // 5. PO Existence Check
  const matchedPo: POComparable | null = matchOutcome.matchedPo;
  if (matchOutcome.matchType === "explicit_po_not_found") {
    flags.poMissingOrAmbiguous = true;
    results.push({
      ruleId: "po_existence",
      ruleName: "Purchase Order Existence Check",
      status: "Failed",
      message: matchOutcome.explanation,
      expected: `Existing PO matching "${extracted.poNumber}"`,
      actual: "Not found",
    });
    discrepancies.push({
      field: "poNumber",
      expected: "Existing PO",
      actual: extracted.poNumber,
      reason: matchOutcome.explanation,
      severity: "warning",
    });
  } else if (matchOutcome.matchType === "ambiguous_match") {
    flags.poMissingOrAmbiguous = true;
    results.push({
      ruleId: "po_existence",
      ruleName: "Purchase Order Existence Check",
      status: "Warning",
      message: matchOutcome.explanation,
      expected: "Single unambiguous PO",
      actual: `${matchOutcome.candidates.length} candidate POs`,
    });
    discrepancies.push({
      field: "poNumber",
      expected: "Single PO reference",
      actual: matchOutcome.candidates.map((c) => c.poNumber).join(", "),
      reason: matchOutcome.explanation,
      severity: "warning",
    });
  } else if (matchOutcome.matchType === "no_match" || !matchedPo) {
    flags.poMissingOrAmbiguous = true;
    results.push({
      ruleId: "po_existence",
      ruleName: "Purchase Order Existence Check",
      status: "Failed",
      message: matchOutcome.explanation,
      expected: "Valid matching PO",
      actual: "No matching PO",
    });
    discrepancies.push({
      field: "poNumber",
      expected: "Matching PO",
      actual: extracted.poNumber || "Missing PO reference",
      reason: matchOutcome.explanation,
      severity: "warning",
    });
  } else {
    results.push({
      ruleId: "po_existence",
      ruleName: "Purchase Order Existence Check",
      status: "Passed",
      message: matchOutcome.explanation,
      expected: matchedPo.poNumber,
      actual: matchedPo.poNumber,
    });
  }

  let convertedTotalInPoCurrency: number | null = extracted.totalAmount ?? null;
  let convertedTotalMinorInPoCurrency: number | null = matchedPo
    ? toMinor(extracted.totalAmount ?? 0, matchedPo.currency)
    : null;

  // Remaining PO-dependent rules (6..11)
  if (!matchedPo) {
    const naRules = [
      ["vendor_mismatch", "Vendor Mismatch Check"],
      ["currency_mismatch", "Currency & Exchange Rate Check"],
      ["quantity_mismatch", "Quantity Mismatch Check"],
      ["unit_price_mismatch", "Unit Price Mismatch Check"],
      ["total_amount_mismatch", "Total Amount Mismatch Check"],
      ["cumulative_over_invoicing", "Cumulative Over-Invoicing Check"],
    ] as const;
    for (const [ruleId, ruleName] of naRules) {
      results.push({
        ruleId,
        ruleName,
        status: "Not Applicable",
        message: "Cannot evaluate PO comparison rule because no single Purchase Order was matched.",
        expected: null,
        actual: null,
      });
    }
  } else {
    const poCurrency = normalizeCurrency(matchedPo.currency);
    const sameCurrency = !invCurrency || invCurrency === poCurrency;

    // Determine exchange-rate conversion when invoice & PO currencies differ
    let fxMultiplier = 1;
    let fxBlocked = false;
    if (invCurrency && invCurrency !== poCurrency) {
      if (!crossCurrency || crossCurrency.rateUnavailable || !crossCurrency.rateToPoCurrency) {
        fxBlocked = true;
        flags.exchangeRateUnavailable = true;
      } else {
        fxMultiplier = crossCurrency.rateToPoCurrency;
        convertedTotalInPoCurrency = new Decimal(extracted.totalAmount ?? 0)
          .times(new Decimal(fxMultiplier))
          .toDecimalPlaces(2)
          .toNumber();
        convertedTotalMinorInPoCurrency = toMinor(convertedTotalInPoCurrency, poCurrency);
      }
    } else {
      convertedTotalInPoCurrency = extracted.totalAmount ?? 0;
      convertedTotalMinorInPoCurrency = toMinor(convertedTotalInPoCurrency, poCurrency);
    }

    // 6. Vendor Mismatch Check
    const vendorMatchesPo = vendorsMatch(
      {
        vendorId: extracted.vendorId,
        vendorName: extracted.vendorName,
        vendorGSTIN: extracted.vendorGSTIN,
      },
      {
        vendorId: matchedPo.vendorId,
        vendorName: matchedPo.vendorName,
        vendorGSTIN: matchedPo.vendorGSTIN,
      }
    );

    if (!extracted.vendorName && !extracted.vendorId) {
      results.push({
        ruleId: "vendor_mismatch",
        ruleName: "Vendor Mismatch Check",
        status: "Warning",
        message: "Invoice vendor is missing, so PO vendor consistency could not be confirmed.",
        expected: matchedPo.vendorName,
        actual: "Missing",
      });
    } else if (!vendorMatchesPo) {
      flags.confirmedVendorMismatch = true;
      results.push({
        ruleId: "vendor_mismatch",
        ruleName: "Vendor Mismatch Check",
        status: "Failed",
        message: `Vendor mismatch: Invoice is from "${extracted.vendorName || extracted.vendorId}", whereas PO ${matchedPo.poNumber} belongs to "${matchedPo.vendorName}".`,
        expected: matchedPo.vendorName,
        actual: extracted.vendorName || extracted.vendorId,
      });
      discrepancies.push({
        field: "vendorName",
        expected: matchedPo.vendorName,
        actual: extracted.vendorName || extracted.vendorId,
        reason: `Invoice vendor does not match PO ${matchedPo.poNumber} vendor.`,
        severity: "critical",
      });
    } else {
      results.push({
        ruleId: "vendor_mismatch",
        ruleName: "Vendor Mismatch Check",
        status: "Passed",
        message: `Invoice vendor "${extracted.vendorName || extracted.vendorId}" matches PO ${matchedPo.poNumber} vendor "${matchedPo.vendorName}".`,
        expected: matchedPo.vendorName,
        actual: extracted.vendorName || extracted.vendorId,
      });
    }

    // 7. Currency & Exchange Rate Check
    if (!invCurrency) {
      results.push({
        ruleId: "currency_mismatch",
        ruleName: "Currency & Exchange Rate Check",
        status: "Failed",
        message: `Invoice currency is missing or ambiguous; PO currency is ${poCurrency}. Please confirm currency manually.`,
        expected: poCurrency,
        actual: "Missing",
      });
    } else if (sameCurrency) {
      results.push({
        ruleId: "currency_mismatch",
        ruleName: "Currency & Exchange Rate Check",
        status: "Passed",
        message: `Currency matches (${poCurrency}).`,
        expected: poCurrency,
        actual: poCurrency,
      });
    } else if (fxBlocked) {
      results.push({
        ruleId: "currency_mismatch",
        ruleName: "Currency & Exchange Rate Check",
        status: "Failed",
        message: `Invoice currency (${invCurrency}) differs from PO currency (${poCurrency}), and no valid Frankfurter or cached exchange rate was available for reconciliation.`,
        expected: `${poCurrency} (or valid FX rate)`,
        actual: invCurrency,
      });
      discrepancies.push({
        field: "currency",
        expected: poCurrency,
        actual: invCurrency,
        reason: "Cross-currency reconciliation blocked because exchange rate was unavailable.",
        severity: "warning",
      });
    } else {
      results.push({
        ruleId: "currency_mismatch",
        ruleName: "Currency & Exchange Rate Check",
        status: crossCurrency?.isStale ? "Warning" : "Passed",
        message: `Cross-currency reconciliation: Invoice (${invCurrency}) converted to PO currency (${poCurrency}) at ${crossCurrency?.provider || "Frankfurter"} rate ${fxMultiplier} (effective ${crossCurrency?.effectiveDate})${crossCurrency?.isStale ? " [STALE CACHE]" : ""}.`,
        expected: poCurrency,
        actual: `${invCurrency} -> ${formatMoney(convertedTotalInPoCurrency, poCurrency)}`,
      });
    }

    // Line-item matching for Quantity & Unit Price checks (using FX multiplier when cross-currency!)
    const qtyIssues: string[] = [];
    const priceIssues: string[] = [];
    const priceToleranceNotes: string[] = [];
    let expectedInvoicedSubtotalMinor = 0;
    let matchedLineCount = 0;

    for (const invItem of extracted.items) {
      const bestPoItem = matchedPo.items
        .map((pi) => {
          const codeScore =
            invItem.itemId && pi.itemId && normalizeCode(invItem.itemId) === normalizeCode(pi.itemId)
              ? 1
              : 0;
          const nameScore = Math.max(
            tokenOverlapScore(invItem.name, pi.name),
            tokenOverlapScore(invItem.description, pi.name)
          );
          return { pi, score: Math.max(codeScore, nameScore) };
        })
        .sort((a, b) => b.score - a.score)[0];

      if (!bestPoItem || bestPoItem.score < 0.45) {
        if (!invItem.isBundled) {
          qtyIssues.push(`Item "${invItem.name}" was not found on PO ${matchedPo.poNumber}.`);
          discrepancies.push({
            field: "lineItem",
            itemName: invItem.name,
            expected: "Item present on PO",
            actual: invItem.name,
            reason: `Line item "${invItem.name}" does not match any item on PO ${matchedPo.poNumber}.`,
            severity: "warning",
          });
        }
        continue;
      }

      matchedLineCount++;
      const poItem = bestPoItem.pi;
      const invQty = invItem.quantity ?? 0;
      const remainingQty = Math.max(0, poItem.orderedQuantity - (poItem.invoicedQuantity ?? 0));

      if (invItem.quantity !== null && invQty > poItem.orderedQuantity) {
        qtyIssues.push(
          `Item "${invItem.name}": invoiced qty (${invQty}) exceeds PO ordered qty (${poItem.orderedQuantity}).`
        );
        discrepancies.push({
          field: "quantity",
          itemName: invItem.name,
          expected: `<= ${poItem.orderedQuantity}`,
          actual: invQty,
          reason: `Invoiced quantity exceeds ordered quantity on PO ${matchedPo.poNumber}.`,
          severity: "warning",
        });
      } else if (
        invItem.quantity !== null &&
        priorDeductedMinorOnMatchedPo === 0 &&
        invQty > remainingQty &&
        poItem.orderedQuantity > 0
      ) {
        qtyIssues.push(
          `Item "${invItem.name}": invoiced qty (${invQty}) exceeds remaining un-invoiced PO qty (${remainingQty}).`
        );
        discrepancies.push({
          field: "quantity",
          itemName: invItem.name,
          expected: `<= ${remainingQty}`,
          actual: invQty,
          reason: `Invoiced quantity exceeds remaining quantity on PO ${matchedPo.poNumber}.`,
          severity: "warning",
        });
      }

      if (!fxBlocked) {
        const poUnitMinor = toMinor(poItem.unitPrice, poCurrency);
        const invUnitConverted =
          invItem.unitPrice !== null && invItem.unitPrice !== undefined
            ? new Decimal(invItem.unitPrice).times(fxMultiplier).toDecimalPlaces(2).toNumber()
            : null;
        const invUnitMinor =
          invUnitConverted !== null ? toMinor(invUnitConverted, poCurrency) : null;

        if (invUnitMinor !== null && poUnitMinor > 0) {
          const tol = isWithinToleranceMinor(poUnitMinor, invUnitMinor, tolerancePercent);
          if (!tol.within) {
            priceIssues.push(
              `Item "${invItem.name}": unit price ${formatMoney(invUnitConverted, poCurrency)} differs by ${tol.diffPercent}% from PO price ${formatMoney(poItem.unitPrice, poCurrency)} (exceeds ${tolerancePercent}% tolerance).`
            );
            discrepancies.push({
              field: "unitPrice",
              itemName: invItem.name,
              expected: poItem.unitPrice,
              actual: invUnitConverted,
              reason: `Unit price variance of ${tol.diffPercent}% exceeds ${tolerancePercent}% tolerance.`,
              severity: "warning",
            });
          } else if (tol.diffMinor !== 0) {
            priceToleranceNotes.push(
              `Item "${invItem.name}": ${formatMoney(invUnitConverted, poCurrency)} vs PO ${formatMoney(poItem.unitPrice, poCurrency)} (${tol.diffPercent}% difference, within ${tolerancePercent}% tolerance).`
            );
          }
        }

        if (invItem.quantity !== null && poUnitMinor > 0) {
          expectedInvoicedSubtotalMinor += Math.round(invItem.quantity * poUnitMinor);
        }
      }
    }

    // 8. Quantity Mismatch Check
    if (extracted.items.length === 0 || matchedLineCount === 0) {
      if (qtyIssues.length > 0) {
        flags.significantDiscrepancy = true;
        results.push({
          ruleId: "quantity_mismatch",
          ruleName: "Quantity Mismatch Check",
          status: "Failed",
          message: qtyIssues.join(" "),
          expected: "PO line items",
          actual: "Unmatched items",
        });
      } else {
        results.push({
          ruleId: "quantity_mismatch",
          ruleName: "Quantity Mismatch Check",
          status: "Not Applicable",
          message: "Bundled or summary invoice without item-level quantities to compare.",
          expected: null,
          actual: null,
        });
      }
    } else if (qtyIssues.length > 0) {
      flags.significantDiscrepancy = true;
      results.push({
        ruleId: "quantity_mismatch",
        ruleName: "Quantity Mismatch Check",
        status: "Failed",
        message: qtyIssues.join(" "),
        expected: "Quantities within PO limits",
        actual: "Quantity mismatch detected",
      });
    } else {
      results.push({
        ruleId: "quantity_mismatch",
        ruleName: "Quantity Mismatch Check",
        status: "Passed",
        message: `All ${matchedLineCount} matched line item quantities are within PO ordered/remaining quantities.`,
        expected: "Within PO quantities",
        actual: "Matched",
      });
    }

    // 9. Unit Price Mismatch Check
    if (fxBlocked || matchedLineCount === 0) {
      results.push({
        ruleId: "unit_price_mismatch",
        ruleName: "Unit Price Mismatch Check",
        status: "Not Applicable",
        message: fxBlocked
          ? "Deferred because cross-currency exchange rate was unavailable."
          : "No matched individual line items with unit prices to compare.",
        expected: null,
        actual: null,
      });
    } else if (priceIssues.length > 0) {
      flags.significantDiscrepancy = true;
      results.push({
        ruleId: "unit_price_mismatch",
        ruleName: "Unit Price Mismatch Check",
        status: "Failed",
        message: priceIssues.join(" "),
        expected: `PO unit prices (±${tolerancePercent}%)`,
        actual: "Exceeded tolerance",
      });
    } else {
      results.push({
        ruleId: "unit_price_mismatch",
        ruleName: "Unit Price Mismatch Check",
        status: "Passed",
        message:
          priceToleranceNotes.length > 0
            ? priceToleranceNotes.join(" ")
            : `All matched unit prices match PO ${matchedPo.poNumber}.`,
        expected: `PO unit prices (±${tolerancePercent}%)`,
        actual: priceToleranceNotes.length > 0 ? "Within tolerance" : "Exact match",
      });
    }

    // 10. Total Amount Mismatch Check (currency-normalized into PO currency)
    if (fxBlocked || convertedTotalMinorInPoCurrency === null) {
      results.push({
        ruleId: "total_amount_mismatch",
        ruleName: "Total Amount Mismatch Check",
        status: "Not Applicable",
        message: "Deferred because cross-currency exchange rate was unavailable.",
        expected: null,
        actual: null,
      });
    } else {
      const poTotalMinor = matchedPo.totalMinor ?? toMinor(matchedPo.totalAmount, poCurrency);
      const poItemsBaseMinor = matchedPo.items.reduce(
        (s, i) => s + Math.round(i.orderedQuantity * toMinor(i.unitPrice, poCurrency)),
        0
      );
      const poTaxMinor = Math.max(0, poTotalMinor - poItemsBaseMinor);

      let expectedInvoiceTotalMinor = poTotalMinor;
      if (expectedInvoicedSubtotalMinor > 0 && poItemsBaseMinor > 0) {
        const proportionalTax =
          poTaxMinor > 0
            ? Math.round((expectedInvoicedSubtotalMinor / poItemsBaseMinor) * poTaxMinor)
            : 0;
        expectedInvoiceTotalMinor = expectedInvoicedSubtotalMinor + proportionalTax;
      } else if (
        convertedTotalMinorInPoCurrency > 0 &&
        convertedTotalMinorInPoCurrency < poTotalMinor &&
        matchedPo.items.length === 0
      ) {
        expectedInvoiceTotalMinor = convertedTotalMinorInPoCurrency;
      }

      const isBundledPartial =
        (extracted.extractionMeta.bundledItemsDetected || matchedLineCount === 0) &&
        convertedTotalMinorInPoCurrency > 0 &&
        convertedTotalMinorInPoCurrency <= matchedPo.remainingMinor + priorDeductedMinorOnMatchedPo;

      if (isBundledPartial && matchedLineCount === 0) {
        results.push({
          ruleId: "total_amount_mismatch",
          ruleName: "Total Amount Mismatch Check",
          status: "Passed",
          message: `Bundled/milestone invoice amount ${formatMoney(convertedTotalInPoCurrency, poCurrency)} fits within PO ${matchedPo.poNumber} remaining balance.`,
          expected: `<= ${formatMoney(matchedPo.remainingAmount, poCurrency)}`,
          actual: formatMoney(convertedTotalInPoCurrency, poCurrency),
        });
      } else {
        const tolCheck = isWithinToleranceMinor(
          expectedInvoiceTotalMinor,
          convertedTotalMinorInPoCurrency,
          tolerancePercent
        );
        const expectedFormatted = formatMoney(
          fromMinor(expectedInvoiceTotalMinor, poCurrency),
          poCurrency
        );
        const actualFormatted = formatMoney(convertedTotalInPoCurrency, poCurrency);

        if (!tolCheck.within) {
          flags.significantDiscrepancy = true;
          results.push({
            ruleId: "total_amount_mismatch",
            ruleName: "Total Amount Mismatch Check",
            status: "Failed",
            message: `Invoice total ${actualFormatted} differs from expected amount ${expectedFormatted} by ${tolCheck.diffPercent}%, exceeding the ${tolerancePercent}% tolerance limit.`,
            expected: `${expectedFormatted} (±${tolerancePercent}%)`,
            actual: actualFormatted,
          });
          discrepancies.push({
            field: "totalAmount",
            expected: fromMinor(expectedInvoiceTotalMinor, poCurrency),
            actual: convertedTotalInPoCurrency,
            reason: `Variance of ${tolCheck.diffPercent}% exceeds ${tolerancePercent}% tolerance.`,
            severity: "warning",
          });
        } else if (tolCheck.diffMinor !== 0) {
          results.push({
            ruleId: "total_amount_mismatch",
            ruleName: "Total Amount Mismatch Check",
            status: "Passed",
            message: `Invoice total ${actualFormatted} vs expected ${expectedFormatted} has a ${tolCheck.diffPercent}% difference, within ${tolerancePercent}% tolerance.`,
            expected: `${expectedFormatted} (±${tolerancePercent}%)`,
            actual: `${actualFormatted} (+${tolCheck.diffPercent}% within tolerance)`,
          });
        } else {
          results.push({
            ruleId: "total_amount_mismatch",
            ruleName: "Total Amount Mismatch Check",
            status: "Passed",
            message: `Invoice total ${actualFormatted} matches expected amount ${expectedFormatted} exactly.`,
            expected: expectedFormatted,
            actual: actualFormatted,
          });
        }
      }
    }

    // 11. Cumulative Over-Invoicing Check (STRICT — tolerance never bypasses PO limit)
    if (fxBlocked || convertedTotalMinorInPoCurrency === null) {
      results.push({
        ruleId: "cumulative_over_invoicing",
        ruleName: "Cumulative Over-Invoicing Check",
        status: "Not Applicable",
        message: "Deferred because cross-currency exchange rate was unavailable.",
        expected: null,
        actual: null,
      });
    } else {
      const poTotalMinor = matchedPo.totalMinor ?? toMinor(matchedPo.totalAmount, poCurrency);
      const effectiveAlreadyInvoicedMinor = Math.max(
        0,
        (matchedPo.invoicedMinor ?? toMinor(matchedPo.invoicedAmount, poCurrency)) -
          priorDeductedMinorOnMatchedPo
      );
      const projectedTotalInvoicedMinor =
        effectiveAlreadyInvoicedMinor + convertedTotalMinorInPoCurrency;
      const effectiveRemainingMinor = Math.max(0, poTotalMinor - effectiveAlreadyInvoicedMinor);

      if (projectedTotalInvoicedMinor > poTotalMinor) {
        flags.cumulativeOverInvoicing = true;
        const excessMinor = projectedTotalInvoicedMinor - poTotalMinor;
        results.push({
          ruleId: "cumulative_over_invoicing",
          ruleName: "Cumulative Over-Invoicing Check",
          status: "Failed",
          message: `Cumulative over-invoicing detected: Already invoiced ${formatMoney(fromMinor(effectiveAlreadyInvoicedMinor, poCurrency), poCurrency)} + this invoice ${formatMoney(convertedTotalInPoCurrency, poCurrency)} = ${formatMoney(fromMinor(projectedTotalInvoicedMinor, poCurrency), poCurrency)}, exceeding PO ${matchedPo.poNumber} limit (${formatMoney(matchedPo.totalAmount, poCurrency)}) by ${formatMoney(fromMinor(excessMinor, poCurrency), poCurrency)}.`,
          expected: `<= ${formatMoney(fromMinor(effectiveRemainingMinor, poCurrency), poCurrency)} remaining`,
          actual: formatMoney(convertedTotalInPoCurrency, poCurrency),
        });
        discrepancies.push({
          field: "cumulativeInvoicedAmount",
          expected: fromMinor(effectiveRemainingMinor, poCurrency),
          actual: convertedTotalInPoCurrency,
          reason: `Exceeds remaining PO balance by ${formatMoney(fromMinor(excessMinor, poCurrency), poCurrency)}.`,
          severity: "critical",
        });
      } else {
        results.push({
          ruleId: "cumulative_over_invoicing",
          ruleName: "Cumulative Over-Invoicing Check",
          status: "Passed",
          message: `Within PO limit: ${formatMoney(fromMinor(projectedTotalInvoicedMinor, poCurrency), poCurrency)} <= ${formatMoney(matchedPo.totalAmount, poCurrency)} (remaining after approval: ${formatMoney(fromMinor(poTotalMinor - projectedTotalInvoicedMinor, poCurrency), poCurrency)}).`,
          expected: `<= ${formatMoney(fromMinor(effectiveRemainingMinor, poCurrency), poCurrency)}`,
          actual: formatMoney(convertedTotalInPoCurrency, poCurrency),
        });
      }
    }
  }

  // 12. Configurable Tolerance Audit
  results.push({
    ruleId: "tolerance_config",
    ruleName: "Configurable Amount Tolerance",
    status: "Passed",
    message: `Evaluated using configured price/amount tolerance of ${tolerancePercent}% (never overrides cumulative PO cap).`,
    expected: `${tolerancePercent}%`,
    actual: `${tolerancePercent}%`,
  });

  return {
    results,
    discrepancies,
    convertedTotalInPoCurrency,
    convertedTotalMinorInPoCurrency,
    flags,
  };
}
