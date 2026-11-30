import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  isWithinToleranceMinor,
  toMinor,
  fromMinor,
  normalizeCurrency,
} from "../app/lib/money";
import { matchInvoiceToPurchaseOrders } from "../app/lib/matching";
import { evaluateInvoiceValidations } from "../app/lib/validation";
import { generateFinalDecision } from "../app/lib/decision";
import { computeContentFingerprint, normalizeText } from "../app/lib/normalize";
import { extractDocumentContent } from "../app/lib/documentExtractor";
import type { ExtractedInvoiceData } from "../app/types/domain";
import type { POComparable } from "../app/lib/matching";

function makePO(overrides: Partial<POComparable> = {}): POComparable {
  const totalAmount = overrides.totalAmount ?? 100000;
  const invoicedAmount = overrides.invoicedAmount ?? 0;
  const remainingAmount = overrides.remainingAmount ?? totalAmount - invoicedAmount;
  const currency = overrides.currency ?? "INR";
  return {
    _id: "po-1",
    poNumber: "PO-2026-101",
    vendorId: "VND-101",
    vendorName: "Apex Industrial Supplies Pvt Ltd",
    vendorNormalizedName: normalizeText("Apex Industrial Supplies Pvt Ltd"),
    vendorGSTIN: "27AABCA1234F1Z5",
    currency,
    totalAmount,
    invoicedAmount,
    remainingAmount,
    totalMinor: toMinor(totalAmount, currency),
    invoicedMinor: toMinor(invoicedAmount, currency),
    remainingMinor: toMinor(remainingAmount, currency),
    status: invoicedAmount === 0 ? "Open" : invoicedAmount >= totalAmount ? "Fully Invoiced" : "Partially Invoiced",
    items: [
      {
        itemId: "IND-501",
        name: "Hydraulic Valve Assembly",
        orderedQuantity: 10,
        invoicedQuantity: 0,
        unitPrice: 10000,
      },
    ],
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<ExtractedInvoiceData> = {}): ExtractedInvoiceData {
  return {
    documentType: "invoice",
    invoiceNumber: "INV-101-A",
    poNumber: "PO-2026-101",
    vendorId: "VND-101",
    vendorName: "Apex Industrial Supplies Pvt Ltd",
    vendorGSTIN: "27AABCA1234F1Z5",
    invoiceDate: "2026-11-05",
    dueDate: "2026-12-05",
    currency: "INR",
    items: [
      {
        itemId: "IND-501",
        name: "Hydraulic Valve Assembly",
        quantity: 4,
        unitPrice: 10000,
        subtotal: 40000,
        totalPrice: 40000,
      },
    ],
    subtotal: 40000,
    taxAmount: 0,
    totalAmount: 40000,
    extractionMeta: {
      explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items", "totalAmount"],
      calculatedOrInferred: [],
      bundledItemsDetected: false,
      taxHandling: "none",
      confidenceNotes: [],
    },
    ...overrides,
  };
}

const APPROVED_VENDOR = {
  _id: "v-1",
  vendorId: "VND-101",
  vendorName: "Apex Industrial Supplies Pvt Ltd",
  normalizedName: normalizeText("Apex Industrial Supplies Pvt Ltd"),
  gstin: "27AABCA1234F1Z5",
  approved: true,
};

test("Minor currency integer arithmetic and tolerance math", () => {
  assert.equal(normalizeCurrency("₹"), "INR");
  assert.equal(toMinor(10000.5, "INR"), 1000050);
  assert.equal(fromMinor(1000050, "INR"), 10000.5);

  // 10,100 vs 10,000 is 1% -> within 2%
  const t1 = isWithinToleranceMinor(toMinor(10000, "INR"), toMinor(10100, "INR"), 2);
  assert.equal(t1.within, true);
  assert.equal(t1.diffPercent, 1);

  // 11,000 vs 10,000 is 10% -> exceeds 2%
  const t2 = isWithinToleranceMinor(toMinor(10000, "INR"), toMinor(11000, "INR"), 2);
  assert.equal(t2.within, false);
  assert.equal(t2.diffPercent, 10);
});

test("Edge Case 1: Split invoices and cumulative over-invoicing", () => {
  // Step A: ₹40,000 on ₹100,000 PO -> APPROVED
  const poInitial = makePO({ totalAmount: 100000, invoicedAmount: 0, remainingAmount: 100000 });
  const invA = makeInvoice({ invoiceNumber: "INV-101-A", totalAmount: 40000, subtotal: 40000, items: [{ itemId: "IND-501", name: "Hydraulic Valve Assembly", quantity: 4, unitPrice: 10000, subtotal: 40000, totalPrice: 40000 }] });
  const matchA = matchInvoiceToPurchaseOrders(invA, [poInitial]);
  const evalA = evaluateInvoiceValidations({
    extracted: invA,
    documentHash: "hash-a",
    contentFingerprint: "fp-a",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: APPROVED_VENDOR,
    existingInvoices: [],
    matchOutcome: matchA,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  const decA = generateFinalDecision({ evaluation: evalA, matchOutcome: matchA, invoiceTotal: 40000, currency: "INR" });
  assert.equal(decA.decision, "APPROVED");

  // Step B: ₹35,000 on ₹60,000 remaining -> APPROVED
  const poAfterA = makePO({
    totalAmount: 100000,
    invoicedAmount: 40000,
    remainingAmount: 60000,
    items: [{ itemId: "IND-501", name: "Hydraulic Valve Assembly", orderedQuantity: 10, invoicedQuantity: 4, unitPrice: 10000 }],
  });
  const invB = makeInvoice({ invoiceNumber: "INV-101-B", totalAmount: 35000, subtotal: 35000, items: [{ itemId: "IND-501", name: "Hydraulic Valve Assembly", quantity: 3.5, unitPrice: 10000, subtotal: 35000, totalPrice: 35000 }] });
  const matchB = matchInvoiceToPurchaseOrders(invB, [poAfterA]);
  const evalB = evaluateInvoiceValidations({
    extracted: invB,
    documentHash: "hash-b",
    contentFingerprint: "fp-b",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: APPROVED_VENDOR,
    existingInvoices: [],
    matchOutcome: matchB,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  const decB = generateFinalDecision({ evaluation: evalB, matchOutcome: matchB, invoiceTotal: 35000, currency: "INR" });
  assert.equal(decB.decision, "APPROVED");

  // Step C: ₹30,000 on ₹25,000 remaining -> REJECTED (even with 50% tolerance configured!)
  const poAfterB = makePO({
    totalAmount: 100000,
    invoicedAmount: 75000,
    remainingAmount: 25000,
    items: [{ itemId: "IND-501", name: "Hydraulic Valve Assembly", orderedQuantity: 10, invoicedQuantity: 7.5, unitPrice: 10000 }],
  });
  const invC = makeInvoice({ invoiceNumber: "INV-101-C", totalAmount: 30000, subtotal: 30000, items: [{ itemId: "IND-501", name: "Hydraulic Valve Assembly", quantity: 3, unitPrice: 10000, subtotal: 30000, totalPrice: 30000 }] });
  const matchC = matchInvoiceToPurchaseOrders(invC, [poAfterB]);
  const evalC = evaluateInvoiceValidations({
    extracted: invC,
    documentHash: "hash-c",
    contentFingerprint: "fp-c",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: APPROVED_VENDOR,
    existingInvoices: [],
    matchOutcome: matchC,
    tolerancePercent: 25, // Confirm tolerance NEVER allows cumulative over-invoicing
    priorDeductedMinorOnMatchedPo: 0,
  });
  const decC = generateFinalDecision({ evaluation: evalC, matchOutcome: matchC, invoiceTotal: 30000, currency: "INR" });
  assert.equal(decC.decision, "REJECTED");
  assert.equal(evalC.flags.cumulativeOverInvoicing, true);
});

test("Edge Case 2: Missing PO reference flags ambiguous matches for manual review", () => {
  const po1 = makePO({
    _id: "po-201",
    poNumber: "PO-2026-201",
    vendorId: "VND-201",
    vendorName: "Metro Office Tech Solutions",
    totalAmount: 40000,
    remainingAmount: 40000,
    items: [{ itemId: "IT-100", name: "Enterprise Wireless Access Point", orderedQuantity: 5, invoicedQuantity: 0, unitPrice: 8000 }],
  });
  const po2 = makePO({
    _id: "po-202",
    poNumber: "PO-2026-202",
    vendorId: "VND-201",
    vendorName: "Metro Office Tech Solutions",
    totalAmount: 40000,
    remainingAmount: 40000,
    items: [{ itemId: "IT-100", name: "Enterprise Wireless Access Point", orderedQuantity: 5, invoicedQuantity: 0, unitPrice: 8000 }],
  });
  const inv = makeInvoice({
    invoiceNumber: "INV-202",
    poNumber: null,
    vendorId: "VND-201",
    vendorName: "Metro Office Tech Solutions",
    totalAmount: 40000,
    subtotal: 40000,
    items: [{ itemId: "IT-100", name: "Enterprise Wireless Access Point", quantity: 5, unitPrice: 8000, subtotal: 40000, totalPrice: 40000 }],
  });

  const match = matchInvoiceToPurchaseOrders(inv, [po1, po2]);
  assert.equal(match.matchType, "ambiguous_match");
  assert.equal(match.matchedPo, null);
  assert.equal(match.candidates.length, 2);

  const evalRes = evaluateInvoiceValidations({
    extracted: inv,
    documentHash: "hash-202",
    contentFingerprint: "fp-202",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: { vendorId: "VND-201", vendorName: "Metro Office Tech Solutions", normalizedName: normalizeText("Metro Office Tech Solutions"), approved: true },
    existingInvoices: [],
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  const decision = generateFinalDecision({ evaluation: evalRes, matchOutcome: match, invoiceTotal: 40000, currency: "INR" });
  assert.equal(decision.decision, "NEEDS_REVIEW");
});

test("Explicitly referenced missing PO is flagged rather than silently matched", () => {
  const po = makePO({ poNumber: "PO-2026-101" });
  const inv = makeInvoice({ poNumber: "PO-NONEXISTENT-999" });
  const match = matchInvoiceToPurchaseOrders(inv, [po]);
  assert.equal(match.matchType, "explicit_po_not_found");
  assert.equal(match.matchedPo, null);
});

test("Edge Case 3: Duplicate invoice detected across different filename/scanned copy", () => {
  const po = makePO();
  const inv = makeInvoice({ invoiceNumber: "INV-101-A" });
  const match = matchInvoiceToPurchaseOrders(inv, [po]);

  const existing = [
    {
      _id: "inv-orig",
      invoiceNumber: "inv-101-a", // case-insensitive match
      vendorId: "VND-101",
      vendorName: "Apex Industrial Supplies Pvt Ltd",
      totalMinor: toMinor(40000, "INR"),
      totalAmount: 40000,
      documentHash: "different-file-hash-pdf",
      contentFingerprint: computeContentFingerprint({ vendorName: "Apex Industrial Supplies Pvt Ltd", invoiceNumber: "INV-101-A", invoiceDate: "2026-11-05", totalMinor: 4000000, items: inv.items }),
      decision: "APPROVED",
      sourceFileName: "INV-101-A_Partial_40k.pdf",
    },
  ];

  const evalDup = evaluateInvoiceValidations({
    extracted: inv,
    documentHash: "scanned-png-hash",
    contentFingerprint: "fp-other",
    ocrApplied: true,
    ocrConfidence: 91,
    extractedTextLength: 250,
    vendorRecord: APPROVED_VENDOR,
    existingInvoices: existing,
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  const dec = generateFinalDecision({ evaluation: evalDup, matchOutcome: match, invoiceTotal: 40000, currency: "INR" });
  assert.equal(evalDup.flags.confirmedDuplicate, true);
  assert.equal(dec.decision, "REJECTED");
});

test("Edge Case 4: Minor price difference (10,100) approved within 2% tolerance vs major discrepancy (11,000) needs review", () => {
  const po = makePO({
    poNumber: "PO-2026-301",
    vendorId: "VND-301",
    vendorName: "Precision Packaging Co",
    totalAmount: 50000,
    remainingAmount: 50000,
    items: [{ itemId: "PKG-10", name: "Corrugated Shipping Pallets", orderedQuantity: 5, invoicedQuantity: 0, unitPrice: 10000 }],
  });
  const vendor = { vendorId: "VND-301", vendorName: "Precision Packaging Co", normalizedName: normalizeText("Precision Packaging Co"), approved: true };

  // 10,100 -> Approved
  const invA = makeInvoice({
    invoiceNumber: "INV-301",
    poNumber: "PO-2026-301",
    vendorId: "VND-301",
    vendorName: "Precision Packaging Co",
    items: [{ itemId: "PKG-10", name: "Corrugated Shipping Pallets", quantity: 1, unitPrice: 10100, subtotal: 10100, totalPrice: 10100 }],
    subtotal: 10100,
    totalAmount: 10100,
  });
  const matchA = matchInvoiceToPurchaseOrders(invA, [po]);
  const evalA = evaluateInvoiceValidations({
    extracted: invA,
    documentHash: "h-301",
    contentFingerprint: "fp-301",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: vendor,
    existingInvoices: [],
    matchOutcome: matchA,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  const decA = generateFinalDecision({ evaluation: evalA, matchOutcome: matchA, invoiceTotal: 10100, currency: "INR" });
  assert.equal(decA.decision, "APPROVED");

  // 11,000 -> Needs Review
  const invB = makeInvoice({
    invoiceNumber: "INV-302",
    poNumber: "PO-2026-301",
    vendorId: "VND-301",
    vendorName: "Precision Packaging Co",
    items: [{ itemId: "PKG-10", name: "Corrugated Shipping Pallets", quantity: 1, unitPrice: 11000, subtotal: 11000, totalPrice: 11000 }],
    subtotal: 11000,
    totalAmount: 11000,
  });
  const matchB = matchInvoiceToPurchaseOrders(invB, [po]);
  const evalB = evaluateInvoiceValidations({
    extracted: invB,
    documentHash: "h-302",
    contentFingerprint: "fp-302",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: vendor,
    existingInvoices: [],
    matchOutcome: matchB,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  const decB = generateFinalDecision({ evaluation: evalB, matchOutcome: matchB, invoiceTotal: 11000, currency: "INR" });
  assert.equal(decB.decision, "NEEDS_REVIEW");
});

test("Unapproved vendor and vendor mismatch are rejected", () => {
  const po = makePO();
  const inv = makeInvoice();
  const match = matchInvoiceToPurchaseOrders(inv, [po]);

  const unapprovedEval = evaluateInvoiceValidations({
    extracted: inv,
    documentHash: "h-u",
    contentFingerprint: "fp-u",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: { ...APPROVED_VENDOR, approved: false },
    existingInvoices: [],
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  assert.equal(
    generateFinalDecision({ evaluation: unapprovedEval, matchOutcome: match, invoiceTotal: 40000, currency: "INR" }).decision,
    "REJECTED"
  );

  const mismatchInv = makeInvoice({ vendorId: "VND-OTHER", vendorName: "Different Supplier Ltd", vendorGSTIN: null });
  const mismatchEval = evaluateInvoiceValidations({
    extracted: mismatchInv,
    documentHash: "h-m",
    contentFingerprint: "fp-m",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: { vendorId: "VND-OTHER", vendorName: "Different Supplier Ltd", normalizedName: "different supplier", approved: true },
    existingInvoices: [],
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  assert.equal(
    generateFinalDecision({ evaluation: mismatchEval, matchOutcome: match, invoiceTotal: 40000, currency: "INR" }).decision,
    "REJECTED"
  );
});

test("Document extractor parses sample PDF, DOCX, CSV, and XLSX files", async () => {
  const samplesDir = path.join(process.cwd(), "public", "samples");

  const pdfBuf = fs.readFileSync(path.join(samplesDir, "INV-101-A_Partial_40k.pdf"));
  const pdfRes = await extractDocumentContent(pdfBuf, "INV-101-A_Partial_40k.pdf", "application/pdf");
  assert.equal(pdfRes.ocrApplied, false);
  assert.match(pdfRes.text, /INV-101-A/);

  const docxBuf = fs.readFileSync(path.join(samplesDir, "INV-101-B_Partial_35k.docx"));
  const docxRes = await extractDocumentContent(docxBuf, "INV-101-B_Partial_35k.docx");
  assert.equal(docxRes.ocrApplied, false);
  assert.match(docxRes.text, /INV-101-B/);

  const csvBuf = fs.readFileSync(path.join(samplesDir, "PO_Procurement_Batch.csv"));
  const csvRes = await extractDocumentContent(csvBuf, "PO_Procurement_Batch.csv");
  assert.equal(csvRes.structuredPOsFromSpreadsheet?.length, 2);

  const xlsxBuf = fs.readFileSync(path.join(samplesDir, "PO_Procurement_Batch.xlsx"));
  const xlsxRes = await extractDocumentContent(xlsxBuf, "PO_Procurement_Batch.xlsx");
  assert.equal(xlsxRes.structuredPOsFromSpreadsheet?.length, 2);
});
