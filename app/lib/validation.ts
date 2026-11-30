import {
  DiscrepancyItem,
  ExtractedInvoiceData,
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

export interface ValidationContext {
  invoiceId?: string;
  extracted: ExtractedInvoiceData;
  documentHash: string;
  contentFingerprint: string;
  ocrApplied: boolean;
  ocrConfidence: number | null;
  extractedTextLength: number;
  vendorRecord: VendorRecord | null;
  existingInvoices: ExistingInvoiceSummary[];
  matchOutcome: POMatchOutcome;
  tolerancePercent: number;
  /** If reprocessing an invoice already deducted from this PO, exclude its prior deduction from remaining check */
  priorDeductedMinorOnMatchedPo: number;
}

export interface ValidationEvaluation {
  results: ValidationResultItem[];
  discrepancies: DiscrepancyItem[];
  flags: {
    confirmedDuplicate: boolean;
    suspiciousDuplicate: boolean;
    unapprovedVendor: boolean;
    confirmedVendorMismatch: boolean;
    cumulativeOverInvoicing: boolean;
    missingCriticalInfo: boolean;
    unclearOcr: boolean;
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
    extractedTextLength,
    vendorRecord,
    existingInvoices,
    matchOutcome,
    tolerancePercent,
    priorDeductedMinorOnMatchedPo,
  } = ctx;

  const results: ValidationResultItem[] = [];
  const discrepancies: DiscrepancyItem[] = [];

  const flags = {
    confirmedDuplicate: false,
    suspiciousDuplicate: false,
    unapprovedVendor: false,
    confirmedVendorMismatch: false,
    cumulativeOverInvoicing: false,
    missingCriticalInfo: false,
    unclearOcr: false,
    poMissingOrAmbiguous: false,
    significantDiscrepancy: false,
  };

  const currency = normalizeCurrency(
    extracted.currency || matchOutcome.matchedPo?.currency || "INR"
  );
  const invTotalMinor = toMinor(extracted.totalAmount ?? 0, currency);

  // 1. Vendor Approval Check
  if (!extracted.vendorName && !extracted.vendorId) {
    flags.unapprovedVendor = false; // Handled by missing critical info
    results.push({
      ruleId: "vendor_approval",
      ruleName: "Vendor Approval Check",
      status: "Failed",
      message: "Vendor identity could not be extracted from the invoice to verify approval status.",
      expected: "Approved registered vendor",
      actual: "Missing vendor details",
    });
  } else if (!vendorRecord) {
    flags.unapprovedVendor = true;
    results.push({
      ruleId: "vendor_approval",
      ruleName: "Vendor Approval Check",
      status: "Failed",
      message: `Vendor "${extracted.vendorName || extracted.vendorId}" is not registered in the approved vendor directory. Vendors are never auto-approved from invoice text.`,
      expected: "Registered & approved vendor",
      actual: "Unregistered / Unapproved",
    });
    discrepancies.push({
      field: "vendorApproval",
      expected: "Approved vendor",
      actual: extracted.vendorName || extracted.vendorId,
      reason: "Vendor is not in the approved vendors list.",
      severity: "critical",
    });
  } else if (!vendorRecord.approved) {
    flags.unapprovedVendor = true;
    results.push({
      ruleId: "vendor_approval",
      ruleName: "Vendor Approval Check",
      status: "Failed",
      message: `Vendor "${vendorRecord.vendorName}" (${vendorRecord.vendorId}) is marked as Unapproved.`,
      expected: "Approved = true",
      actual: "Approved = false",
    });
    discrepancies.push({
      field: "vendorApproval",
      expected: "Approved",
      actual: "Unapproved",
      reason: `Vendor "${vendorRecord.vendorName}" is currently unapproved.`,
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

  // 2. Duplicate Invoice Detection (Vendor + Invoice Number, Document Hash, Content Fingerprint)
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
  const similarAmountVendorDup =
    !confirmedDup && !hashDup && !fingerprintDup && invTotalMinor > 0
      ? others.find(
          (other) =>
            vendorsMatch(
              { vendorId: extracted.vendorId, vendorName: extracted.vendorName },
              { vendorId: other.vendorId, vendorName: other.vendorName }
            ) &&
            (other.totalMinor ?? toMinor(other.totalAmount ?? 0, currency)) === invTotalMinor &&
            normalizeCode(other.invoiceNumber) !== "" &&
            invNumNorm !== "" &&
            normalizeCode(other.invoiceNumber) === invNumNorm
        )
      : undefined;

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
      reason: `Duplicate invoice detected for vendor "${extracted.vendorName}" (matched prior upload "${confirmedDup.sourceFileName || confirmedDup._id}").`,
      severity: "critical",
    });
  } else if (hashDup || fingerprintDup || similarAmountVendorDup) {
    const matchRef = hashDup || fingerprintDup || similarAmountVendorDup;
    flags.suspiciousDuplicate = true;
    results.push({
      ruleId: "duplicate_detection",
      ruleName: "Duplicate Invoice Detection",
      status: "Warning",
      message: hashDup
        ? `Suspicious duplicate: Uploaded file matches exact SHA-256 document hash of prior invoice "${matchRef?.invoiceNumber || matchRef?.sourceFileName}".`
        : `Suspicious duplicate: Content fingerprint and line-item/amount details match prior invoice "${matchRef?.invoiceNumber || matchRef?.sourceFileName}".`,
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
  if (!extracted.currency) missingFields.push("currency");
  if (!extracted.items || extracted.items.length === 0) missingFields.push("lineItems");

  if (missingFields.length > 0) {
    flags.missingCriticalInfo = true;
    results.push({
      ruleId: "critical_info",
      ruleName: "Missing Critical Information Check",
      status: "Failed",
      message: `Missing critical invoice fields: ${missingFields.join(", ")}.`,
      expected: "invoiceNumber, vendorName, totalAmount, currency, lineItems",
      actual: `Missing: ${missingFields.join(", ")}`,
    });
    discrepancies.push({
      field: "criticalFields",
      expected: "All critical fields present",
      actual: missingFields.join(", "),
      reason: `Critical fields could not be extracted: ${missingFields.join(", ")}.`,
      severity: "warning",
    });
  } else if (ocrApplied && ((ocrConfidence !== null && ocrConfidence < 45) || extractedTextLength < 30)) {
    flags.unclearOcr = true;
    results.push({
      ruleId: "critical_info",
      ruleName: "Missing Critical Information & OCR Check",
      status: "Warning",
      message: `OCR completed with low confidence (${ocrConfidence ?? "unknown"}%). Manual review recommended to verify extracted numbers.`,
      expected: "Clear readable text (OCR >= 45%)",
      actual: `OCR confidence ${ocrConfidence ?? "low"}%`,
    });
  } else {
    results.push({
      ruleId: "critical_info",
      ruleName: "Missing Critical Information Check",
      status: "Passed",
      message: ocrApplied
        ? `All critical fields extracted cleanly (OCR confidence: ${ocrConfidence ?? "N/A"}%).`
        : "All critical fields (invoice number, vendor, currency, line items, total) extracted.",
      expected: "All critical fields present",
      actual: "Complete",
    });
  }

  // 4. Invoice Calculation Verification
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
        const expectedLineSub = toMinor(item.quantity * item.unitPrice, currency);
        sumItemSubtotalsMinor += expectedLineSub;
        const actualLineSub = item.subtotal !== null && item.subtotal !== undefined
          ? toMinor(item.subtotal, currency)
          : null;
        if (actualLineSub !== null && Math.abs(actualLineSub - expectedLineSub) > 2) {
          calcIssues.push(
            `Item "${item.name}": qty (${item.quantity}) × unitPrice (${item.unitPrice}) = ${fromMinor(expectedLineSub, currency)}, but line subtotal is ${item.subtotal}.`
          );
        }
        const lineTotal = item.totalPrice !== null && item.totalPrice !== undefined
          ? toMinor(item.totalPrice, currency)
          : expectedLineSub + toMinor(item.taxAmount ?? 0, currency);
        sumItemTotalsMinor += lineTotal;
      } else if (item.totalPrice !== null && item.totalPrice !== undefined) {
        sumItemTotalsMinor += toMinor(item.totalPrice, currency);
        sumItemSubtotalsMinor += toMinor(item.subtotal ?? item.totalPrice, currency);
      } else {
        allItemsHaveTotals = false;
      }
    }

    const subtotalMinor = extracted.subtotal !== null ? toMinor(extracted.subtotal, currency) : null;
    const taxMinor = extracted.taxAmount !== null ? toMinor(extracted.taxAmount, currency) : 0;

    if (subtotalMinor !== null && extracted.taxAmount !== null) {
      const expectedGrand = subtotalMinor + taxMinor;
      if (Math.abs(expectedGrand - invTotalMinor) > 2) {
        calcIssues.push(
          `Subtotal (${extracted.subtotal}) + Tax (${extracted.taxAmount}) = ${fromMinor(expectedGrand, currency)}, but invoice total is ${extracted.totalAmount}.`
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
        `Sum of line items (${fromMinor(sumItemTotalsMinor, currency)}) does not equal invoice total (${extracted.totalAmount}).`
      );
    }

    if (calcIssues.length > 0) {
      flags.significantDiscrepancy = true;
      results.push({
        ruleId: "invoice_calculations",
        ruleName: "Invoice Calculation Verification",
        status: "Failed",
        message: calcIssues.join(" "),
        expected: formatMoney(fromMinor(sumItemTotalsMinor || invTotalMinor, currency), currency),
        actual: formatMoney(extracted.totalAmount, currency),
      });
      discrepancies.push({
        field: "invoiceCalculation",
        expected: fromMinor(sumItemTotalsMinor, currency),
        actual: extracted.totalAmount,
        reason: calcIssues.join(" "),
        severity: "warning",
      });
    } else {
      results.push({
        ruleId: "invoice_calculations",
        ruleName: "Invoice Calculation Verification",
        status: "Passed",
        message: "Line item extensions, subtotal, tax, and grand total reconcile cleanly.",
        expected: formatMoney(extracted.totalAmount, currency),
        actual: formatMoney(extracted.totalAmount, currency),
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

  // Remaining PO-dependent rules (6..11)
  if (!matchedPo) {
    const naRules = [
      ["vendor_mismatch", "Vendor Mismatch Check"],
      ["currency_mismatch", "Currency Mismatch Check"],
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

    // 7. Currency Mismatch Check
    if (!extracted.currency) {
      results.push({
        ruleId: "currency_mismatch",
        ruleName: "Currency Mismatch Check",
        status: "Warning",
        message: `Invoice currency was not explicitly extracted; PO currency is ${poCurrency}.`,
        expected: poCurrency,
        actual: "Missing",
      });
    } else if (normalizeCurrency(extracted.currency) !== poCurrency) {
      flags.significantDiscrepancy = true;
      results.push({
        ruleId: "currency_mismatch",
        ruleName: "Currency Mismatch Check",
        status: "Failed",
        message: `Currency mismatch: Invoice currency is ${normalizeCurrency(extracted.currency)}, while PO ${matchedPo.poNumber} is in ${poCurrency}.`,
        expected: poCurrency,
        actual: normalizeCurrency(extracted.currency),
      });
      discrepancies.push({
        field: "currency",
        expected: poCurrency,
        actual: normalizeCurrency(extracted.currency),
        reason: "Invoice currency does not match Purchase Order currency.",
        severity: "warning",
      });
    } else {
      results.push({
        ruleId: "currency_mismatch",
        ruleName: "Currency Mismatch Check",
        status: "Passed",
        message: `Currency matches (${poCurrency}).`,
        expected: poCurrency,
        actual: poCurrency,
      });
    }

    // Line-item matching for Quantity & Unit Price checks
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

      // Quantity check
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

      // Unit price check with tolerance
      const poUnitMinor = toMinor(poItem.unitPrice, poCurrency);
      const invUnitMinor =
        invItem.unitPrice !== null && invItem.unitPrice !== undefined
          ? toMinor(invItem.unitPrice, poCurrency)
          : null;

      if (invUnitMinor !== null && poUnitMinor > 0) {
        const tol = isWithinToleranceMinor(poUnitMinor, invUnitMinor, tolerancePercent);
        if (!tol.within) {
          priceIssues.push(
            `Item "${invItem.name}": unit price ${formatMoney(invItem.unitPrice, poCurrency)} differs by ${tol.diffPercent}% from PO price ${formatMoney(poItem.unitPrice, poCurrency)} (exceeds ${tolerancePercent}% tolerance).`
          );
          discrepancies.push({
            field: "unitPrice",
            itemName: invItem.name,
            expected: poItem.unitPrice,
            actual: invItem.unitPrice,
            reason: `Unit price variance of ${tol.diffPercent}% exceeds ${tolerancePercent}% tolerance.`,
            severity: "warning",
          });
        } else if (tol.diffMinor !== 0) {
          priceToleranceNotes.push(
            `Item "${invItem.name}": unit price ${formatMoney(invItem.unitPrice, poCurrency)} vs PO ${formatMoney(poItem.unitPrice, poCurrency)} (${tol.diffPercent}% difference, within ${tolerancePercent}% tolerance).`
          );
        }
      }

      if (invItem.quantity !== null && poUnitMinor > 0) {
        expectedInvoicedSubtotalMinor += Math.round(invItem.quantity * poUnitMinor);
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
    if (matchedLineCount === 0) {
      results.push({
        ruleId: "unit_price_mismatch",
        ruleName: "Unit Price Mismatch Check",
        status: "Not Applicable",
        message: "No matched individual line items with unit prices to compare.",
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
            : `All matched unit prices exactly match PO ${matchedPo.poNumber}.`,
        expected: `PO unit prices (±${tolerancePercent}%)`,
        actual: priceToleranceNotes.length > 0 ? "Within tolerance" : "Exact match",
      });
    }

    // 10. Total Amount Mismatch Check (against expected value of invoiced items or full PO)
    const poTotalMinor = matchedPo.totalMinor ?? toMinor(matchedPo.totalAmount, poCurrency);
    const poTaxMinor = toMinor(
      Math.max(0, matchedPo.totalAmount - (matchedPo.items.reduce((s, i) => s + i.orderedQuantity * i.unitPrice, 0))),
      poCurrency
    );
    // Expected amount for invoiced items: if item quantities match full PO or invoice is for subset of items, compute expected total
    const poItemsBaseMinor = matchedPo.items.reduce(
      (s, i) => s + Math.round(i.orderedQuantity * toMinor(i.unitPrice, poCurrency)),
      0
    );

    let expectedInvoiceTotalMinor = poTotalMinor;
    if (expectedInvoicedSubtotalMinor > 0 && poItemsBaseMinor > 0) {
      // Scale PO tax proportionally to invoiced base if PO has tax
      const proportionalTax =
        poTaxMinor > 0
          ? Math.round((expectedInvoicedSubtotalMinor / poItemsBaseMinor) * poTaxMinor)
          : 0;
      expectedInvoiceTotalMinor = expectedInvoicedSubtotalMinor + proportionalTax;
    } else if (invTotalMinor > 0 && invTotalMinor < poTotalMinor && matchedPo.items.length === 0) {
      // Partial lump-sum invoice without line items
      expectedInvoiceTotalMinor = invTotalMinor;
    }

    // When comparing partial invoices against remaining balance (Edge Case 1: ₹40k + ₹35k against ₹100k PO),
    // if line items match expectedInvoicedSubtotalMinor, expectedInvoiceTotalMinor matches the partial amount!
    // What if a partial invoice has bundled/summary items where expectedInvoicedSubtotalMinor === 0 and invTotalMinor <= remaining?
    // Wait: if invoice items matched PO items and quantities were partial (e.g. 4 of 10), expectedInvoicedSubtotalMinor is 4 * unitPrice!
    // What if invoice is a bundled partial invoice (e.g. "Milestone 1 - 40% of PO" for ₹40,000 against ₹100,000)?
    // Let's handle bundled partial invoices cleanly so valid partial invoices don't falsely fail total_amount_mismatch!
    const isBundledPartial =
      (extracted.extractionMeta.bundledItemsDetected || matchedLineCount === 0) &&
      invTotalMinor > 0 &&
      invTotalMinor <= (matchedPo.remainingMinor + priorDeductedMinorOnMatchedPo);

    if (isBundledPartial && matchedLineCount === 0) {
      results.push({
        ruleId: "total_amount_mismatch",
        ruleName: "Total Amount Mismatch Check",
        status: "Passed",
        message: `Bundled/milestone invoice amount ${formatMoney(extracted.totalAmount, poCurrency)} fits within PO ${matchedPo.poNumber} remaining balance (${formatMoney(fromMinor(matchedPo.remainingMinor + priorDeductedMinorOnMatchedPo, poCurrency), poCurrency)}).`,
        expected: `<= ${formatMoney(matchedPo.remainingAmount, poCurrency)}`,
        actual: formatMoney(extracted.totalAmount, poCurrency),
      });
    } else {
      const tolCheck = isWithinToleranceMinor(
        expectedInvoiceTotalMinor,
        invTotalMinor,
        tolerancePercent
      );
      const expectedFormatted = formatMoney(fromMinor(expectedInvoiceTotalMinor, poCurrency), poCurrency);
      const actualFormatted = formatMoney(extracted.totalAmount, poCurrency);
      const maxAllowedFormatted = formatMoney(
        fromMinor(expectedInvoiceTotalMinor + tolCheck.maxAllowedMinor, poCurrency),
        poCurrency
      );

      if (!tolCheck.within) {
        flags.significantDiscrepancy = true;
        results.push({
          ruleId: "total_amount_mismatch",
          ruleName: "Total Amount Mismatch Check",
          status: "Failed",
          message: `Invoice total ${actualFormatted} differs from expected amount ${expectedFormatted} by ${tolCheck.diffPercent}% (${formatMoney(fromMinor(Math.abs(tolCheck.diffMinor), poCurrency), poCurrency)}), exceeding the ${tolerancePercent}% tolerance limit (max allowed: ${maxAllowedFormatted}).`,
          expected: `${expectedFormatted} (±${tolerancePercent}%)`,
          actual: actualFormatted,
        });
        discrepancies.push({
          field: "totalAmount",
          expected: fromMinor(expectedInvoiceTotalMinor, poCurrency),
          actual: extracted.totalAmount,
          reason: `Variance of ${tolCheck.diffPercent}% exceeds ${tolerancePercent}% tolerance.`,
          severity: "warning",
        });
      } else if (tolCheck.diffMinor !== 0) {
        results.push({
          ruleId: "total_amount_mismatch",
          ruleName: "Total Amount Mismatch Check",
          status: "Passed",
          message: `Invoice total ${actualFormatted} vs expected ${expectedFormatted} has a ${tolCheck.diffPercent}% difference (${formatMoney(fromMinor(Math.abs(tolCheck.diffMinor), poCurrency), poCurrency)}), which is within the configured ${tolerancePercent}% tolerance (max allowed variance: ±${formatMoney(fromMinor(tolCheck.maxAllowedMinor, poCurrency), poCurrency)}).`,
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

    // 11. Cumulative Over-Invoicing Check (STRICT — tolerance NEVER permits exceeding PO total!)
    const effectiveAlreadyInvoicedMinor = Math.max(
      0,
      (matchedPo.invoicedMinor ?? toMinor(matchedPo.invoicedAmount, poCurrency)) -
        priorDeductedMinorOnMatchedPo
    );
    const projectedTotalInvoicedMinor = effectiveAlreadyInvoicedMinor + invTotalMinor;
    const effectiveRemainingMinor = Math.max(0, poTotalMinor - effectiveAlreadyInvoicedMinor);

    if (projectedTotalInvoicedMinor > poTotalMinor) {
      flags.cumulativeOverInvoicing = true;
      const excessMinor = projectedTotalInvoicedMinor - poTotalMinor;
      results.push({
        ruleId: "cumulative_over_invoicing",
        ruleName: "Cumulative Over-Invoicing Check",
        status: "Failed",
        message: `Cumulative over-invoicing detected: Already invoiced ${formatMoney(fromMinor(effectiveAlreadyInvoicedMinor, poCurrency), poCurrency)} + this invoice ${formatMoney(extracted.totalAmount, poCurrency)} = ${formatMoney(fromMinor(projectedTotalInvoicedMinor, poCurrency), poCurrency)}, which exceeds PO ${matchedPo.poNumber} limit of ${formatMoney(matchedPo.totalAmount, poCurrency)} by ${formatMoney(fromMinor(excessMinor, poCurrency), poCurrency)}. Tolerance is never applied to bypass the PO limit.`,
        expected: `<= ${formatMoney(fromMinor(effectiveRemainingMinor, poCurrency), poCurrency)} remaining`,
        actual: formatMoney(extracted.totalAmount, poCurrency),
      });
      discrepancies.push({
        field: "cumulativeInvoicedAmount",
        expected: fromMinor(effectiveRemainingMinor, poCurrency),
        actual: extracted.totalAmount,
        reason: `Exceeds remaining PO balance of ${formatMoney(fromMinor(effectiveRemainingMinor, poCurrency), poCurrency)} by ${formatMoney(fromMinor(excessMinor, poCurrency), poCurrency)}.`,
        severity: "critical",
      });
    } else {
      results.push({
        ruleId: "cumulative_over_invoicing",
        ruleName: "Cumulative Over-Invoicing Check",
        status: "Passed",
        message: `Within PO limit: Already invoiced ${formatMoney(fromMinor(effectiveAlreadyInvoicedMinor, poCurrency), poCurrency)} + this invoice ${formatMoney(extracted.totalAmount, poCurrency)} = ${formatMoney(fromMinor(projectedTotalInvoicedMinor, poCurrency), poCurrency)} <= PO total ${formatMoney(matchedPo.totalAmount, poCurrency)} (remaining after approval: ${formatMoney(fromMinor(poTotalMinor - projectedTotalInvoicedMinor, poCurrency), poCurrency)}).`,
        expected: `<= ${formatMoney(fromMinor(effectiveRemainingMinor, poCurrency), poCurrency)}`,
        actual: formatMoney(extracted.totalAmount, poCurrency),
      });
    }
  }

  // 12. Configurable Amount Tolerance Check (Audit Rule)
  results.push({
    ruleId: "tolerance_config",
    ruleName: "Configurable Amount Tolerance",
    status: "Passed",
    message: `Evaluated using configured price/amount tolerance of ${tolerancePercent}% (strictly blocked from overriding cumulative PO limits).`,
    expected: `${tolerancePercent}%`,
    actual: `${tolerancePercent}%`,
  });

  return { results, discrepancies, flags };
}
