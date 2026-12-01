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
import { preprocessImageSelectively } from "../app/lib/imagePreprocess";
import { evaluateExtractionReliability } from "../app/lib/extractionRouter";
import { classifyTechnicalFailure, TechnicalEngineError } from "../app/lib/gemini";
import { assessCriticalFieldOcrConfidence } from "../app/lib/ocr";
import { ExtractedInvoiceZodSchema } from "../app/lib/schemas";
import { convertAmountDecimal } from "../app/lib/currency";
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
    status:
      invoicedAmount === 0
        ? "Open"
        : invoicedAmount >= totalAmount
          ? "Fully Invoiced"
          : "Partially Invoiced",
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
    discountAmount: 0,
    taxAmount: 0,
    totalAmount: 40000,
    extractionMeta: {
      explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items", "totalAmount"],
      calculatedOrInferred: [],
      bundledItemsDetected: false,
      taxHandling: "none",
      confidenceNotes: [],
      uncertainFields: [],
      ambiguousValues: [],
      supportingReferences: [],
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

  const t1 = isWithinToleranceMinor(toMinor(10000, "INR"), toMinor(10100, "INR"), 2);
  assert.equal(t1.within, true);
  assert.equal(t1.diffPercent, 1);

  const t2 = isWithinToleranceMinor(toMinor(10000, "INR"), toMinor(11000, "INR"), 2);
  assert.equal(t2.within, false);
  assert.equal(t2.diffPercent, 10);
});

test("Split invoices and cumulative over-invoicing", () => {
  const poInitial = makePO({ totalAmount: 100000, invoicedAmount: 0, remainingAmount: 100000 });
  const invA = makeInvoice({
    invoiceNumber: "INV-101-A",
    totalAmount: 40000,
    subtotal: 40000,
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
  });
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
  const decA = generateFinalDecision({
    evaluation: evalA,
    matchOutcome: matchA,
    invoiceTotal: 40000,
    currency: "INR",
  });
  assert.equal(decA.decision, "APPROVED");

  const poAfterB = makePO({
    totalAmount: 100000,
    invoicedAmount: 75000,
    remainingAmount: 25000,
    items: [
      {
        itemId: "IND-501",
        name: "Hydraulic Valve Assembly",
        orderedQuantity: 10,
        invoicedQuantity: 7.5,
        unitPrice: 10000,
      },
    ],
  });
  const invC = makeInvoice({
    invoiceNumber: "INV-101-C",
    totalAmount: 30000,
    subtotal: 30000,
    items: [
      {
        itemId: "IND-501",
        name: "Hydraulic Valve Assembly",
        quantity: 3,
        unitPrice: 10000,
        subtotal: 30000,
        totalPrice: 30000,
      },
    ],
  });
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
    tolerancePercent: 25,
    priorDeductedMinorOnMatchedPo: 0,
  });
  const decC = generateFinalDecision({
    evaluation: evalC,
    matchOutcome: matchC,
    invoiceTotal: 30000,
    currency: "INR",
  });
  assert.equal(decC.decision, "REJECTED");
  assert.equal(evalC.flags.cumulativeOverInvoicing, true);
});

test("Zod schema validation and extraction reliability checks", () => {
  const parsed = ExtractedInvoiceZodSchema.parse({
    invoiceNumber: "N/A",
    totalAmount: "₹ 12,500.50",
    currency: null,
    items: [{ name: "Widget", quantity: 2, unitPrice: 6000, subtotal: 12000 }],
  });
  assert.equal(parsed.invoiceNumber, null);
  assert.equal(parsed.totalAmount, 12500.5);

  // Ambiguous handwritten total + math inconsistency must trigger Needs Review without mutating values
  const inv = makeInvoice({
    totalAmount: 45000,
    subtotal: 40000,
    extractionMeta: {
      explicitlyExtracted: ["totalAmount"],
      calculatedOrInferred: [],
      bundledItemsDetected: false,
      taxHandling: "none",
      confidenceNotes: [],
      uncertainFields: [{ field: "totalAmount", reason: "Ambiguous handwritten digit" }],
      ambiguousValues: ["45000 vs 40000"],
    },
  });
  const rel = evaluateExtractionReliability({
    extracted: inv,
    ocrApplied: false,
    ocrConfidence: null,
    ocrWords: [],
    ocrThreshold: 80,
    imageQualityWarnings: [],
    excessivelyBlurry: false,
  });
  assert.equal(rel.needsReview, true);
  assert.equal(inv.totalAmount, 45000); // Preserved untouched!
});

test("Technical failure classification distinguishes API outage from schema/uncertainty", () => {
  assert.equal(classifyTechnicalFailure(new Error("429 RESOURCE_EXHAUSTED rate limit")), true);
  assert.equal(classifyTechnicalFailure(new Error("fetch failed ECONNREFUSED")), true);
  assert.equal(classifyTechnicalFailure(new TechnicalEngineError("gemini", "Timeout", true)), true);
  assert.equal(classifyTechnicalFailure(new TechnicalEngineError("gemini", "Bad schema", false)), false);
  assert.equal(classifyTechnicalFailure(new Error("Unexpected token in JSON")), false);
});

test("Word-level OCR confidence flags low-confidence critical fields even when page confidence is high", () => {
  const inv = makeInvoice({ invoiceNumber: "INV-998", totalAmount: 40000 });
  const assessment = assessCriticalFieldOcrConfidence(
    inv,
    [
      { text: "APEX", confidence: 97 },
      { text: "INV-998", confidence: 58 }, // below 80 threshold!
      { text: "40000", confidence: 95 },
    ],
    80
  );
  assert.equal(assessment.fieldConfidences.invoiceNumber, 58);
  assert.equal(assessment.lowConfidenceFields.length, 1);
  assert.equal(assessment.lowConfidenceFields[0].field, "invoiceNumber");
});

test("Sharp image quality inspection detects blurry/low-contrast vs clear images", async () => {
  const clearBuf = fs.readFileSync(
    path.join(process.cwd(), "public", "samples", "INV-101-A_Scanned_Duplicate.png")
  );
  const clearPrep = await preprocessImageSelectively(clearBuf);
  assert.equal(clearPrep.quality.excessivelyBlurry, false);

  const blurryBuf = fs.readFileSync(
    path.join(process.cwd(), "public", "samples", "INV-402_Blurry_LowContrast.png")
  );
  const blurryPrep = await preprocessImageSelectively(blurryBuf);
  assert.equal(blurryPrep.quality.needsPreprocessing, true);
  assert.ok(blurryPrep.processedBuffer !== null);
  assert.ok(blurryPrep.preprocessingApplied.length > 0);
});

test("Cross-currency reconciliation converts USD invoice to INR PO and blocks when FX unavailable", () => {
  const poInr = makePO({
    poNumber: "PO-2026-301",
    vendorId: "VND-301",
    vendorName: "Precision Packaging Co",
    currency: "INR",
    totalAmount: 50000,
    remainingAmount: 50000,
    items: [
      {
        itemId: "PKG-10",
        name: "Corrugated Shipping Pallets",
        orderedQuantity: 5,
        invoicedQuantity: 0,
        unitPrice: 10000,
      },
    ],
  });

  // 110 USD * 91 INR/USD = 10,010 INR (within 2% of 10,000 INR!)
  const invUsd = makeInvoice({
    invoiceNumber: "INV-403-USD",
    poNumber: "PO-2026-301",
    vendorId: "VND-301",
    vendorName: "Precision Packaging Co",
    currency: "USD",
    items: [
      {
        itemId: "PKG-10",
        name: "Corrugated Shipping Pallets",
        quantity: 1,
        unitPrice: 110,
        subtotal: 110,
        totalPrice: 110,
      },
    ],
    subtotal: 110,
    totalAmount: 110,
  });

  assert.equal(convertAmountDecimal(110, 91), 10010);

  const match = matchInvoiceToPurchaseOrders(invUsd, [poInr]);
  const vendor = {
    vendorId: "VND-301",
    vendorName: "Precision Packaging Co",
    normalizedName: normalizeText("Precision Packaging Co"),
    approved: true,
  };

  // With valid historical FX rate -> APPROVED
  const evalWithFx = evaluateInvoiceValidations({
    extracted: invUsd,
    documentHash: "h-usd",
    contentFingerprint: "fp-usd",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: vendor,
    existingInvoices: [],
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
    crossCurrency: {
      invoiceCurrency: "USD",
      poCurrency: "INR",
      rateToPoCurrency: 91,
      effectiveDate: "2026-11-25",
      provider: "frankfurter",
      isStale: false,
      rateUnavailable: false,
    },
  });
  assert.equal(evalWithFx.convertedTotalInPoCurrency, 10010);
  const decFx = generateFinalDecision({
    evaluation: evalWithFx,
    matchOutcome: match,
    invoiceTotal: evalWithFx.convertedTotalInPoCurrency,
    currency: "INR",
  });
  assert.equal(decFx.decision, "APPROVED");

  // With FX API unavailable & no cache -> NEEDS_REVIEW (never assumes rate 1!)
  const evalNoFx = evaluateInvoiceValidations({
    extracted: invUsd,
    documentHash: "h-usd-2",
    contentFingerprint: "fp-usd-2",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: vendor,
    existingInvoices: [],
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
    crossCurrency: {
      invoiceCurrency: "USD",
      poCurrency: "INR",
      rateToPoCurrency: null,
      effectiveDate: null,
      provider: null,
      isStale: false,
      rateUnavailable: true,
    },
  });
  assert.equal(evalNoFx.flags.exchangeRateUnavailable, true);
  const decNoFx = generateFinalDecision({
    evaluation: evalNoFx,
    matchOutcome: match,
    invoiceTotal: 110,
    currency: "USD",
  });
  assert.equal(decNoFx.decision, "NEEDS_REVIEW");
});

test("Missing currency triggers Needs Review and blocks approval", () => {
  const po = makePO();
  const invNoCurr = makeInvoice({ currency: null });
  const match = matchInvoiceToPurchaseOrders(invNoCurr, [po]);
  const ev = evaluateInvoiceValidations({
    extracted: invNoCurr,
    documentHash: "h-nc",
    contentFingerprint: "fp-nc",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: APPROVED_VENDOR,
    existingInvoices: [],
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  assert.equal(ev.flags.missingCurrency, true);
  const dec = generateFinalDecision({
    evaluation: ev,
    matchOutcome: match,
    invoiceTotal: 40000,
    currency: "INR",
  });
  assert.equal(dec.decision, "NEEDS_REVIEW");
});

test("Duplicate invoice across different filename/format and unregistered vendor setting behavior", () => {
  const po = makePO();
  const inv = makeInvoice({ invoiceNumber: "INV-101-A" });
  const match = matchInvoiceToPurchaseOrders(inv, [po]);

  const evalDup = evaluateInvoiceValidations({
    extracted: inv,
    documentHash: "scanned-png-hash",
    contentFingerprint: computeContentFingerprint({
      vendorName: inv.vendorName,
      invoiceNumber: inv.invoiceNumber,
      invoiceDate: inv.invoiceDate,
      totalMinor: 4000000,
      items: inv.items,
    }),
    ocrApplied: true,
    ocrConfidence: 91,
    extractedTextLength: 250,
    vendorRecord: APPROVED_VENDOR,
    existingInvoices: [
      {
        _id: "inv-orig",
        invoiceNumber: "inv-101-a",
        vendorId: "VND-101",
        vendorName: "Apex Industrial Supplies Pvt Ltd",
        totalMinor: toMinor(40000, "INR"),
        totalAmount: 40000,
        documentHash: "different-file-hash-pdf",
        decision: "APPROVED",
        sourceFileName: "INV-101-A_Partial_40k.pdf",
      },
    ],
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  assert.equal(evalDup.flags.confirmedDuplicate, true);
  assert.equal(
    generateFinalDecision({
      evaluation: evalDup,
      matchOutcome: match,
      invoiceTotal: 40000,
      currency: "INR",
    }).decision,
    "REJECTED"
  );

  // Unregistered vendor allowed when requireVendorApproval is false (default), rejected when true
  const evalUnregAllowed = evaluateInvoiceValidations({
    extracted: inv,
    documentHash: "h-u1",
    contentFingerprint: "fp-u1",
    ocrApplied: false,
    ocrConfidence: null,
    extractedTextLength: 200,
    vendorRecord: null,
    requireVendorApproval: false,
    existingInvoices: [],
    matchOutcome: match,
    tolerancePercent: 2,
    priorDeductedMinorOnMatchedPo: 0,
  });
  assert.equal(evalUnregAllowed.flags.unapprovedVendor, false);
  assert.equal(
    generateFinalDecision({
      evaluation: evalUnregAllowed,
      matchOutcome: match,
      invoiceTotal: 40000,
      currency: "INR",
    }).decision,
    "APPROVED"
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
