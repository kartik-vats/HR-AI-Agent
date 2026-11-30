import { DecisionStatus } from "../types/domain";
import { ValidationEvaluation } from "./validation";
import { POComparable, POMatchOutcome } from "./matching";
import { formatMoney } from "./money";

export interface DecisionOutcome {
  decision: Exclude<DecisionStatus, "PENDING">;
  explanation: string;
  recommendedAction: string;
}

export function generateFinalDecision(params: {
  evaluation: ValidationEvaluation;
  matchOutcome: POMatchOutcome;
  invoiceTotal: number | null;
  currency: string;
}): DecisionOutcome {
  const { evaluation, matchOutcome, invoiceTotal, currency } = params;
  const { flags } = evaluation;
  const matchedPo: POComparable | null = matchOutcome.matchedPo;

  // Priority 1: REJECTED conditions
  // - Confirmed duplicate invoice
  // - Unapproved vendor
  // - Confirmed vendor mismatch
  // - Cumulative invoice amount exceeds the PO limit
  if (flags.confirmedDuplicate) {
    return {
      decision: "REJECTED",
      explanation:
        "Rejected because this invoice is a confirmed duplicate (matching vendor identity and invoice number already exist in the system).",
      recommendedAction:
        "Do not pay. Notify the vendor or AP team that this invoice number was already submitted.",
    };
  }

  if (flags.unapprovedVendor) {
    return {
      decision: "REJECTED",
      explanation:
        "Rejected because the vendor is either unregistered or marked as unapproved in Vendor Management.",
      recommendedAction:
        "Complete vendor onboarding and approve the vendor on the Vendors page before reprocessing.",
    };
  }

  if (flags.confirmedVendorMismatch) {
    return {
      decision: "REJECTED",
      explanation: `Rejected due to confirmed vendor mismatch between the invoice and Purchase Order ${matchedPo?.poNumber || ""}.`,
      recommendedAction:
        "Verify the referenced PO number and reject or request a corrected invoice from the supplier.",
    };
  }

  if (flags.cumulativeOverInvoicing) {
    return {
      decision: "REJECTED",
      explanation: `Rejected because approving ${formatMoney(invoiceTotal, currency)} would cause cumulative invoiced amounts to exceed the remaining balance (${formatMoney(matchedPo?.remainingAmount ?? 0, matchedPo?.currency || currency)}) on PO ${matchedPo?.poNumber || ""}.`,
      recommendedAction:
        "Reject over-billed invoice or request a formal PO amendment / change order before re-submitting.",
    };
  }

  // Priority 2: NEEDS REVIEW conditions
  // - Missing critical information
  // - Ambiguous PO match
  // - Unclear OCR results
  // - Significant price or quantity discrepancy
  // - No matching PO found
  // - Suspicious duplicate
  const reviewReasons: string[] = [];
  if (flags.missingCriticalInfo) reviewReasons.push("missing critical invoice fields");
  if (flags.unclearOcr) reviewReasons.push("low OCR confidence");
  if (flags.poMissingOrAmbiguous) {
    reviewReasons.push(
      matchOutcome.matchType === "ambiguous_match"
        ? `ambiguous PO match (${matchOutcome.candidates.length} candidate POs)`
        : matchOutcome.matchType === "explicit_po_not_found"
          ? "referenced PO does not exist"
          : "no matching Purchase Order found"
    );
  }
  if (flags.suspiciousDuplicate) reviewReasons.push("suspicious duplicate content/document hash");
  if (flags.significantDiscrepancy) reviewReasons.push("price, quantity, currency, or calculation discrepancy outside tolerance");

  if (reviewReasons.length > 0) {
    return {
      decision: "NEEDS_REVIEW",
      explanation: `Flagged for manual review due to: ${reviewReasons.join("; ")}.`,
      recommendedAction:
        matchOutcome.matchType === "ambiguous_match"
          ? "Review the candidate Purchase Orders listed below, select or verify the intended PO, and reprocess or manually resolve."
          : "Inspect the validation breakdown and extracted document fields, resolve discrepancies with procurement/vendor, and reprocess.",
    };
  }

  // Priority 3: APPROVED
  return {
    decision: "APPROVED",
    explanation: `Approved: Vendor is approved, invoice is unique, all critical fields are present, and amounts/quantities align with PO ${matchedPo?.poNumber || ""} within configured tolerance and remaining balance.`,
    recommendedAction:
      "Proceed to payment scheduling. Consumed PO balance has been updated.",
  };
}
