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

  // Priority 1: REJECTED conditions (hard financial/compliance safeguards)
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
        "Rejected because the vendor is marked as unapproved or unregistered under strict vendor approval rules.",
      recommendedAction:
        "Verify vendor compliance and approve the vendor on the Vendors page before reprocessing.",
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

  // Priority 2: NEEDS REVIEW conditions (never auto-approve uncertain extraction or unresolved issues!)
  const reviewReasons: string[] = [];
  if (flags.extractionUncertainty) reviewReasons.push("extraction uncertainty or conflicting extracted fields");
  if (flags.missingCriticalInfo) reviewReasons.push("missing critical invoice fields");
  if (flags.missingCurrency) reviewReasons.push("missing or ambiguous currency");
  if (flags.unclearOcr) reviewReasons.push("low Tesseract OCR confidence");
  if (flags.exchangeRateUnavailable) reviewReasons.push("exchange rate unavailable for cross-currency reconciliation");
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
  if (flags.significantDiscrepancy) {
    reviewReasons.push("price, quantity, currency, or calculation discrepancy outside tolerance");
  }

  if (reviewReasons.length > 0) {
    return {
      decision: "NEEDS_REVIEW",
      explanation: `Flagged for manual review due to: ${reviewReasons.join("; ")}.`,
      recommendedAction:
        matchOutcome.matchType === "ambiguous_match"
          ? "Review the candidate Purchase Orders below, select the intended PO, verify fields, and revalidate."
          : "Inspect highlighted uncertain/discrepant fields, edit extracted data or upload a clearer copy, and rerun validation.",
    };
  }

  // Priority 3: APPROVED
  return {
    decision: "APPROVED",
    explanation: `Approved: Invoice is unique, extraction is verified, all critical fields are present, and amounts/quantities align with PO ${matchedPo?.poNumber || ""} within configured tolerance and remaining balance.`,
    recommendedAction:
      "Proceed to payment tracking. Consumed PO balance has been updated.",
  };
}
