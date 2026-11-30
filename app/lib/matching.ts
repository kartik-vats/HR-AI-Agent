import { CandidatePOMatch } from "../types/domain";
import { normalizeCurrency, toMinor } from "./money";
import { normalizeCode, tokenOverlapScore } from "./normalize";

export interface POComparable {
  _id: string;
  poNumber: string;
  vendorId?: string | null;
  vendorName: string;
  vendorNormalizedName?: string;
  vendorGSTIN?: string | null;
  currency: string;
  totalAmount: number;
  invoicedAmount: number;
  remainingAmount: number;
  totalMinor: number;
  invoicedMinor: number;
  remainingMinor: number;
  status: "Open" | "Partially Invoiced" | "Fully Invoiced";
  items: Array<{
    itemId?: string | null;
    name: string;
    description?: string | null;
    orderedQuantity: number;
    invoicedQuantity?: number;
    unitPrice: number;
    unitPriceMinor?: number;
    totalPrice?: number | null;
  }>;
}

export interface InvoiceComparable {
  poNumber?: string | null;
  vendorId?: string | null;
  vendorName?: string | null;
  vendorGSTIN?: string | null;
  currency?: string | null;
  totalAmount?: number | null;
  totalMinor?: number;
  items: Array<{
    itemId?: string | null;
    name: string;
    description?: string | null;
    quantity?: number | null;
    unitPrice?: number | null;
  }>;
}

export type POMatchOutcome = {
  matchType:
    | "exact_po_match"
    | "explicit_po_not_found"
    | "inferred_single_match"
    | "ambiguous_match"
    | "no_match";
  matchedPo: POComparable | null;
  candidates: CandidatePOMatch[];
  explanation: string;
};

export function vendorsMatch(
  inv: { vendorId?: string | null; vendorName?: string | null; vendorGSTIN?: string | null },
  po: { vendorId?: string | null; vendorName?: string | null; vendorGSTIN?: string | null }
): boolean {
  if (inv.vendorId && po.vendorId && normalizeCode(inv.vendorId) === normalizeCode(po.vendorId)) {
    return true;
  }
  if (inv.vendorGSTIN && po.vendorGSTIN && normalizeCode(inv.vendorGSTIN) === normalizeCode(po.vendorGSTIN)) {
    return true;
  }
  const score = tokenOverlapScore(inv.vendorName, po.vendorName);
  return score >= 0.6;
}

export function matchInvoiceToPurchaseOrders(
  invoice: InvoiceComparable,
  allPOs: POComparable[]
): POMatchOutcome {
  const refPo = normalizeCode(invoice.poNumber);

  // 1. Exact PO number match when explicitly referenced
  if (refPo) {
    const exact = allPOs.find((po) => normalizeCode(po.poNumber) === refPo);
    if (!exact) {
      return {
        matchType: "explicit_po_not_found",
        matchedPo: null,
        candidates: [],
        explanation: `Invoice explicitly references PO "${invoice.poNumber}", which does not exist in the system. Flagged rather than silently matching another PO.`,
      };
    }

    return {
      matchType: "exact_po_match",
      matchedPo: exact,
      candidates: [
        {
          poId: String(exact._id),
          poNumber: exact.poNumber,
          vendorName: exact.vendorName,
          totalAmount: exact.totalAmount,
          remainingAmount: exact.remainingAmount,
          currency: exact.currency,
          score: 100,
          matchReason: `Exact PO number match (${exact.poNumber})`,
        },
      ],
      explanation: `Matched directly via explicit PO number "${exact.poNumber}".`,
    };
  }

  // 2. PO number missing: search same-vendor POs and compare items, prices, quantities, currency, and remaining balance
  const sameVendorPOs = allPOs.filter((po) => vendorsMatch(invoice, po));
  if (sameVendorPOs.length === 0) {
    return {
      matchType: "no_match",
      matchedPo: null,
      candidates: [],
      explanation: "Invoice has no PO reference and no purchase orders were found for this vendor.",
    };
  }

  const invCurrency = invoice.currency ? normalizeCurrency(invoice.currency) : null;
  const invTotalMinor =
    invoice.totalMinor && invoice.totalMinor > 0
      ? invoice.totalMinor
      : toMinor(invoice.totalAmount ?? 0, invCurrency);

  const scored: Array<{ po: POComparable; score: number; reasons: string[] }> = [];

  for (const po of sameVendorPOs) {
    let score = 20; // vendor match baseline
    const reasons: string[] = ["Vendor matched"];
    const poCurrency = normalizeCurrency(po.currency);

    if (!invCurrency || invCurrency === poCurrency) {
      score += 15;
      reasons.push(`Currency matched (${poCurrency})`);
    } else {
      score -= 30;
      reasons.push(`Currency mismatch (${invCurrency} vs ${poCurrency})`);
    }

    // Compare line items (names, quantities, unit prices)
    if (invoice.items.length > 0 && po.items.length > 0) {
      let matchedItemCount = 0;
      let priceMatchCount = 0;
      let qtyFitsCount = 0;

      for (const invItem of invoice.items) {
        const bestPoItem = po.items
          .map((pi) => {
            const codeMatch =
              invItem.itemId && pi.itemId && normalizeCode(invItem.itemId) === normalizeCode(pi.itemId)
                ? 1
                : 0;
            const nameScore = Math.max(
              tokenOverlapScore(invItem.name, pi.name),
              tokenOverlapScore(invItem.description, pi.name)
            );
            return { pi, sim: Math.max(codeMatch, nameScore) };
          })
          .sort((a, b) => b.sim - a.sim)[0];

        if (bestPoItem && bestPoItem.sim >= 0.5) {
          matchedItemCount++;
          const invUnitMinor = toMinor(invItem.unitPrice ?? 0, poCurrency);
          const poUnitMinor = toMinor(bestPoItem.pi.unitPrice, poCurrency);
          if (invUnitMinor > 0 && poUnitMinor > 0) {
            const diffPct = Math.abs(invUnitMinor - poUnitMinor) / poUnitMinor;
            if (diffPct <= 0.05) priceMatchCount++;
          }
          const remQty = bestPoItem.pi.orderedQuantity - (bestPoItem.pi.invoicedQuantity ?? 0);
          if (invItem.quantity !== null && invItem.quantity !== undefined && invItem.quantity <= remQty) {
            qtyFitsCount++;
          }
        }
      }

      if (matchedItemCount > 0) {
        const itemRatio = matchedItemCount / invoice.items.length;
        score += Math.round(itemRatio * 35);
        reasons.push(`${matchedItemCount}/${invoice.items.length} line item(s) matched`);
      }
      if (priceMatchCount > 0) {
        score += 15;
        reasons.push(`${priceMatchCount} unit price(s) align`);
      }
      if (qtyFitsCount > 0) {
        score += 5;
        reasons.push(`Quantities fit remaining PO qty`);
      }
    }

    // Compare invoice amount against remaining PO balance
    const remMinor = po.remainingMinor ?? toMinor(po.remainingAmount, poCurrency);
    if (invTotalMinor > 0 && remMinor >= invTotalMinor) {
      score += 15;
      if (remMinor === invTotalMinor) {
        score += 10;
        reasons.push("Exact match to remaining PO balance");
      } else {
        reasons.push("Fits within remaining PO balance");
      }
    } else if (invTotalMinor > 0 && po.status === "Fully Invoiced") {
      score -= 20;
      reasons.push("PO already fully invoiced");
    }

    if (score >= 40) {
      scored.push({ po, score, reasons });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return {
      matchType: "no_match",
      matchedPo: null,
      candidates: [],
      explanation:
        "Invoice has no PO number; same-vendor POs exist, but line items/amounts/currency did not match any open PO sufficiently.",
    };
  }

  const candidates: CandidatePOMatch[] = scored.map((s) => ({
    poId: String(s.po._id),
    poNumber: s.po.poNumber,
    vendorName: s.po.vendorName,
    totalAmount: s.po.totalAmount,
    remainingAmount: s.po.remainingAmount,
    currency: s.po.currency,
    score: s.score,
    matchReason: s.reasons.join("; "),
  }));

  // If multiple plausible open POs match (or top candidates are close / both plausible)
  const viable = scored.filter((s) => s.po.status !== "Fully Invoiced" && s.score >= 50);
  if (viable.length > 1 || (scored.length > 1 && scored[0].score - scored[1].score <= 25)) {
    return {
      matchType: "ambiguous_match",
      matchedPo: null,
      candidates,
      explanation: `Invoice is missing a PO number and ${candidates.length} possible matching purchase orders were found for ${sameVendorPOs[0].vendorName}. Flagged for manual review instead of guessing.`,
    };
  }

  // Single unambiguous candidate
  const best = scored[0].po;
  return {
    matchType: "inferred_single_match",
    matchedPo: best,
    candidates,
    explanation: `Invoice had no PO number, but uniquely matched PO "${best.poNumber}" via vendor, line items, and remaining balance (${scored[0].reasons.join("; ")}).`,
  };
}
