import Invoice from "../models/Invoice";
import PurchaseOrder from "../models/PurchaseOrder";
import Settings from "../models/Settings";
import Vendor from "../models/Vendor";
import {
  ExtractedInvoiceData,
  ProcessingTimelineStep,
  TimelineStepStatus,
} from "../types/domain";
import { generateFinalDecision } from "./decision";
import { extractDocumentContent } from "./documentExtractor";
import {
  extractInvoiceWithGroq,
  validateAndNormalizeExtractedInvoice,
} from "./groq";
import { matchInvoiceToPurchaseOrders, POComparable } from "./matching";
import { formatMoney, fromMinor, normalizeCurrency, toMinor } from "./money";
import {
  computeContentFingerprint,
  normalizeCode,
  normalizeText,
  sha256String,
} from "./normalize";
import {
  evaluateInvoiceValidations,
  ExistingInvoiceSummary,
  VendorRecord,
} from "./validation";

function step(
  num: number,
  name: string,
  status: TimelineStepStatus,
  detail: string
): ProcessingTimelineStep {
  return {
    step: num,
    name,
    status,
    timestamp: new Date().toISOString(),
    detail,
  };
}

export async function getActiveTolerancePercent(): Promise<number> {
  const settings = await Settings.findOne({ key: "default" }).lean();
  if (!settings || typeof settings.amountTolerancePercent !== "number") {
    await Settings.updateOne(
      { key: "default" },
      { $setOnInsert: { key: "default", amountTolerancePercent: 2 } },
      { upsert: true }
    );
    return 2;
  }
  return settings.amountTolerancePercent;
}

async function reversePriorPoDeduction(invoiceDoc: {
  _id: unknown;
  poDeducted?: boolean;
  poDeductedMinor?: number;
  appliedToPoId?: unknown;
  items?: Array<{ name: string; itemId?: string | null; quantity?: number | null }>;
}) {
  if (!invoiceDoc.poDeducted || !invoiceDoc.appliedToPoId || !invoiceDoc.poDeductedMinor) {
    return;
  }

  const po = await PurchaseOrder.findById(invoiceDoc.appliedToPoId);
  if (po) {
    const newInvoicedMinor = Math.max(0, (po.invoicedMinor || 0) - invoiceDoc.poDeductedMinor);
    const totalMinor = po.totalMinor || toMinor(po.totalAmount, po.currency);
    const newRemainingMinor = Math.max(0, totalMinor - newInvoicedMinor);
    const currency = normalizeCurrency(po.currency);

    po.invoicedMinor = newInvoicedMinor;
    po.remainingMinor = newRemainingMinor;
    po.invoicedAmount = fromMinor(newInvoicedMinor, currency);
    po.remainingAmount = fromMinor(newRemainingMinor, currency);
    po.status =
      newInvoicedMinor === 0
        ? "Open"
        : newInvoicedMinor >= totalMinor
          ? "Fully Invoiced"
          : "Partially Invoiced";

    // Reverse item-level invoicedQuantity best-effort
    if (Array.isArray(invoiceDoc.items) && Array.isArray(po.items)) {
      for (const invItem of invoiceDoc.items) {
        if (!invItem.quantity) continue;
        const matchedItem = po.items.find(
          (pi: { itemId?: string | null; name: string }) =>
            (invItem.itemId && pi.itemId && normalizeCode(invItem.itemId) === normalizeCode(pi.itemId)) ||
            normalizeText(invItem.name) === normalizeText(pi.name)
        );
        if (matchedItem) {
          matchedItem.invoicedQuantity = Math.max(
            0,
            (matchedItem.invoicedQuantity || 0) - invItem.quantity
          );
        }
      }
    }

    await po.save();
  }

  await Invoice.updateOne(
    { _id: invoiceDoc._id },
    { $set: { poDeducted: false, poDeductedMinor: 0, appliedToPoId: null } }
  );
}

async function applyAtomicPoDeduction(
  poId: string,
  invoiceTotalMinor: number,
  currency: string,
  invoiceItems: Array<{ name: string; itemId?: string | null; quantity?: number | null }>
): Promise<{ success: boolean; updatedPo: POComparable | null }> {
  const factor = normalizeCurrency(currency) === "JPY" ? 1 : 100;

  // Atomic conditional update: succeeds ONLY if invoicedMinor + invoiceTotalMinor <= totalMinor
  const updated = await PurchaseOrder.findOneAndUpdate(
    {
      _id: poId,
      $expr: {
        $lte: [{ $add: ["$invoicedMinor", invoiceTotalMinor] }, "$totalMinor"],
      },
    },
    [
      {
        $set: {
          invoicedMinor: { $add: ["$invoicedMinor", invoiceTotalMinor] },
          remainingMinor: {
            $max: [
              0,
              { $subtract: ["$totalMinor", { $add: ["$invoicedMinor", invoiceTotalMinor] }] },
            ],
          },
          invoicedAmount: {
            $round: [{ $divide: [{ $add: ["$invoicedMinor", invoiceTotalMinor] }, factor] }, 2],
          },
          remainingAmount: {
            $round: [
              {
                $divide: [
                  {
                    $max: [
                      0,
                      {
                        $subtract: [
                          "$totalMinor",
                          { $add: ["$invoicedMinor", invoiceTotalMinor] },
                        ],
                      },
                    ],
                  },
                  factor,
                ],
              },
              2,
            ],
          },
          status: {
            $cond: [
              { $gte: [{ $add: ["$invoicedMinor", invoiceTotalMinor] }, "$totalMinor"] },
              "Fully Invoiced",
              "Partially Invoiced",
            ],
          },
        },
      },
    ],
    { returnDocument: "after", updatePipeline: true, includeResultMetadata: false }
  );

  if (!updated) {
    return { success: false, updatedPo: null };
  }

  // Update item invoicedQuantity cleanly
  if (Array.isArray(invoiceItems) && Array.isArray(updated.items)) {
    let changed = false;
    for (const invItem of invoiceItems) {
      if (!invItem.quantity) continue;
      const poItem = updated.items.find(
        (pi: { itemId?: string | null; name: string }) =>
          (invItem.itemId && pi.itemId && normalizeCode(invItem.itemId) === normalizeCode(pi.itemId)) ||
          normalizeText(invItem.name) === normalizeText(pi.name)
      );
      if (poItem) {
        poItem.invoicedQuantity = (poItem.invoicedQuantity || 0) + invItem.quantity;
        changed = true;
      }
    }
    if (changed) {
      await updated.save();
    }
  }

  return { success: true, updatedPo: updated.toObject() as unknown as POComparable };
}

async function findVendorRecord(extracted: ExtractedInvoiceData): Promise<VendorRecord | null> {
  if (extracted.vendorId) {
    const byId = await Vendor.findOne({ vendorId: extracted.vendorId.trim() }).lean();
    if (byId) return byId as unknown as VendorRecord;
  }
  if (extracted.vendorGSTIN) {
    const byGstin = await Vendor.findOne({ gstin: extracted.vendorGSTIN.trim() }).lean();
    if (byGstin) return byGstin as unknown as VendorRecord;
  }
  if (extracted.vendorName) {
    const norm = normalizeText(extracted.vendorName);
    const byNorm = await Vendor.findOne({ normalizedName: norm }).lean();
    if (byNorm) return byNorm as unknown as VendorRecord;

    const all = await Vendor.find().lean();
    const partial = all.find(
      (v) =>
        norm &&
        v.normalizedName &&
        (v.normalizedName.includes(norm) || norm.includes(v.normalizedName))
    );
    if (partial) return partial as unknown as VendorRecord;
  }
  return null;
}

export interface ProcessUploadedInvoiceInput {
  fileBuffer: Buffer;
  fileName: string;
  mimeType?: string;
  isSyntheticDemo?: boolean;
}

export async function processNewInvoiceUpload(input: ProcessUploadedInvoiceInput) {
  const timeline: ProcessingTimelineStep[] = [];

  timeline.push(
    step(
      1,
      "Document uploaded",
      "completed",
      `Received "${input.fileName}" (${(input.fileBuffer.length / 1024).toFixed(1)} KB).`
    )
  );

  const extraction = await extractDocumentContent(
    input.fileBuffer,
    input.fileName,
    input.mimeType
  );

  timeline.push(
    step(
      2,
      "Text extraction completed",
      extraction.text ? "completed" : "failed",
      extraction.text
        ? `Extracted ${extraction.text.length} characters from ${extraction.extension.toUpperCase()} document.`
        : "No readable text found in document."
    )
  );

  timeline.push(
    step(
      3,
      "OCR applied, if necessary",
      extraction.ocrApplied ? "completed" : "skipped",
      extraction.ocrApplied
        ? `Tesseract OCR applied (average confidence: ${extraction.ocrConfidence ?? "N/A"}%).`
        : "Machine-readable document; OCR not required."
    )
  );

  if (!extraction.text || extraction.text.trim().length === 0) {
    throw new Error(`Could not extract any readable text from "${input.fileName}".`);
  }

  const { normalized, rawJson } = await extractInvoiceWithGroq(
    input.fileName,
    extraction.text
  );

  timeline.push(
    step(
      4,
      "AI extraction completed",
      "completed",
      `Groq structured extraction parsed invoice "${normalized.invoiceNumber || "Unknown"}" with ${normalized.items.length} line item(s).`
    )
  );

  // Store preview data up to 4MB base64
  const sourceFileData =
    input.fileBuffer.length <= 4 * 1024 * 1024
      ? input.fileBuffer.toString("base64")
      : null;

  return await evaluateAndSaveInvoice({
    existingInvoiceDoc: null,
    extracted: normalized,
    rawExtractedJson: rawJson,
    extractedText: extraction.text,
    ocrApplied: extraction.ocrApplied,
    ocrConfidence: extraction.ocrConfidence,
    sourceFileName: input.fileName,
    sourceMimeType: extraction.mimeType,
    sourceFileData,
    documentHash: extraction.documentHash,
    timelinePrefix: timeline,
    isSyntheticDemo: Boolean(input.isSyntheticDemo),
  });
}

export async function reprocessExistingInvoice(invoiceId: string) {
  const existing = await Invoice.findById(invoiceId);
  if (!existing) {
    throw new Error("Invoice not found");
  }

  const timeline: ProcessingTimelineStep[] = [
    step(
      1,
      "Document uploaded",
      "completed",
      `Loaded stored invoice "${existing.sourceFileName || existing.invoiceNumber || invoiceId}".`
    ),
    step(
      2,
      "Text extraction completed",
      "completed",
      `Reused extracted text (${(existing.extractedText || "").length} chars).`
    ),
    step(
      3,
      "OCR applied, if necessary",
      existing.ocrApplied ? "completed" : "skipped",
      existing.ocrApplied
        ? `Previous OCR text reused (confidence: ${existing.ocrConfidence ?? "N/A"}%).`
        : "Machine-readable document; OCR not required."
    ),
    step(
      4,
      "AI extraction completed",
      "completed",
      "Reused validated structured extraction JSON for deterministic re-evaluation."
    ),
  ];

  const extracted: ExtractedInvoiceData = existing.rawExtractedJson
    ? validateAndNormalizeExtractedInvoice(existing.rawExtractedJson as Record<string, unknown>)
    : {
        documentType: "invoice",
        invoiceNumber: existing.invoiceNumber || null,
        poNumber: existing.poNumber || null,
        vendorId: existing.vendorId || null,
        vendorName: existing.vendorName || null,
        vendorGSTIN: existing.vendorGSTIN || null,
        invoiceDate: existing.invoiceDate ? new Date(existing.invoiceDate).toISOString().slice(0, 10) : null,
        dueDate: existing.dueDate ? new Date(existing.dueDate).toISOString().slice(0, 10) : null,
        currency: existing.currency || null,
        items: (existing.items || []).map((it) => ({
          itemId: it.itemId || null,
          name: String(it.name || "Item"),
          description: it.description || null,
          hsnCode: it.hsnCode || null,
          unit: it.unit || null,
          quantity: typeof it.quantity === "number" ? it.quantity : null,
          unitPrice: typeof it.unitPrice === "number" ? it.unitPrice : null,
          taxRate: typeof it.taxRate === "number" ? it.taxRate : null,
          taxAmount: typeof it.taxAmount === "number" ? it.taxAmount : null,
          subtotal: typeof it.subtotal === "number" ? it.subtotal : null,
          totalPrice: typeof it.totalPrice === "number" ? it.totalPrice : null,
          isBundled: Boolean(it.isBundled),
        })),
        subtotal: typeof existing.subtotal === "number" ? existing.subtotal : null,
        taxAmount: typeof existing.taxAmount === "number" ? existing.taxAmount : null,
        totalAmount: typeof existing.totalAmount === "number" ? existing.totalAmount : null,
        extractionMeta: existing.extractionMeta || {
          explicitlyExtracted: [],
          calculatedOrInferred: [],
          bundledItemsDetected: false,
          taxHandling: "none",
          confidenceNotes: [],
        },
      };

  return await evaluateAndSaveInvoice({
    existingInvoiceDoc: existing,
    extracted,
    rawExtractedJson: existing.rawExtractedJson || extracted,
    extractedText: existing.extractedText || "",
    ocrApplied: Boolean(existing.ocrApplied),
    ocrConfidence: existing.ocrConfidence ?? null,
    sourceFileName: existing.sourceFileName || "invoice",
    sourceMimeType: existing.sourceMimeType || "application/octet-stream",
    sourceFileData: existing.sourceFileData || null,
    documentHash: existing.documentHash || sha256String(existing.extractedText || String(existing._id)),
    timelinePrefix: timeline,
    isSyntheticDemo: Boolean(existing.isSyntheticDemo),
  });
}

export async function evaluateAndSaveInvoice(params: {
  existingInvoiceDoc: InstanceType<typeof Invoice> | null;
  extracted: ExtractedInvoiceData;
  rawExtractedJson: unknown;
  extractedText: string;
  ocrApplied: boolean;
  ocrConfidence: number | null;
  sourceFileName: string;
  sourceMimeType: string;
  sourceFileData: string | null;
  documentHash: string;
  timelinePrefix: ProcessingTimelineStep[];
  isSyntheticDemo: boolean;
}) {
  const {
    existingInvoiceDoc,
    extracted,
    rawExtractedJson,
    extractedText,
    ocrApplied,
    ocrConfidence,
    sourceFileName,
    sourceMimeType,
    sourceFileData,
    documentHash,
    timelinePrefix,
    isSyntheticDemo,
  } = params;

  const timeline = [...timelinePrefix];
  const currency = normalizeCurrency(extracted.currency || "INR");
  const subtotalMinor = toMinor(extracted.subtotal ?? 0, currency);
  const taxMinor = toMinor(extracted.taxAmount ?? 0, currency);
  const totalMinor = toMinor(extracted.totalAmount ?? 0, currency);

  const contentFingerprint = computeContentFingerprint({
    vendorName: extracted.vendorName,
    invoiceNumber: extracted.invoiceNumber,
    invoiceDate: extracted.invoiceDate,
    totalMinor,
    items: extracted.items,
  });

  timeline.push(
    step(
      5,
      "Structured data validated",
      "completed",
      `Validated schema types and converted amounts to integer minor units (${totalMinor} minor units in ${currency}).`
    )
  );

  const tolerancePercent = await getActiveTolerancePercent();

  const [vendorRecord, existingInvoicesRaw, allPOsRaw] = await Promise.all([
    findVendorRecord(extracted),
    Invoice.find(
      {},
      {
        _id: 1,
        invoiceNumber: 1,
        vendorId: 1,
        vendorName: 1,
        vendorNormalizedName: 1,
        vendorGSTIN: 1,
        totalMinor: 1,
        totalAmount: 1,
        documentHash: 1,
        contentFingerprint: 1,
        decision: 1,
        sourceFileName: 1,
      }
    ).lean(),
    PurchaseOrder.find({}).lean(),
  ]);

  const existingInvoices = existingInvoicesRaw as unknown as ExistingInvoiceSummary[];
  const allPOs = allPOsRaw as unknown as POComparable[];

  const matchOutcome = matchInvoiceToPurchaseOrders(
    {
      poNumber: extracted.poNumber,
      vendorId: extracted.vendorId,
      vendorName: extracted.vendorName,
      vendorGSTIN: extracted.vendorGSTIN,
      currency: extracted.currency,
      totalAmount: extracted.totalAmount,
      totalMinor,
      items: extracted.items,
    },
    allPOs
  );

  // Check if this invoice already deducted from the matched PO during a previous run
  const alreadyDeductedSamePo =
    Boolean(existingInvoiceDoc?.poDeducted) &&
    Boolean(matchOutcome.matchedPo) &&
    String(existingInvoiceDoc?.appliedToPoId) === String(matchOutcome.matchedPo?._id);

  const priorDeductedMinorOnMatchedPo = alreadyDeductedSamePo
    ? existingInvoiceDoc?.poDeductedMinor || 0
    : 0;

  const evaluation = evaluateInvoiceValidations({
    invoiceId: existingInvoiceDoc ? String(existingInvoiceDoc._id) : undefined,
    extracted,
    documentHash,
    contentFingerprint,
    ocrApplied,
    ocrConfidence,
    extractedTextLength: extractedText.length,
    vendorRecord,
    existingInvoices,
    matchOutcome,
    tolerancePercent,
    priorDeductedMinorOnMatchedPo,
  });

  const dupRule = evaluation.results.find((r) => r.ruleId === "duplicate_detection");
  timeline.push(
    step(
      6,
      "Duplicate check performed",
      dupRule?.status === "Failed" ? "failed" : "completed",
      dupRule?.message || "Duplicate check completed."
    )
  );

  const vendorRule = evaluation.results.find((r) => r.ruleId === "vendor_approval");
  timeline.push(
    step(
      7,
      "Vendor verified",
      vendorRule?.status === "Failed" ? "failed" : "completed",
      vendorRule?.message || "Vendor check completed."
    )
  );

  timeline.push(
    step(
      8,
      "Purchase order matched",
      matchOutcome.matchedPo ? "completed" : "failed",
      matchOutcome.explanation
    )
  );

  const failedFin = evaluation.results.filter((r) => r.status === "Failed").length;
  const warnFin = evaluation.results.filter((r) => r.status === "Warning").length;
  timeline.push(
    step(
      9,
      "Financial rules evaluated",
      failedFin > 0 ? "failed" : "completed",
      `Evaluated ${evaluation.results.length} deterministic rules (${failedFin} failed, ${warnFin} warning, tolerance ${tolerancePercent}%).`
    )
  );

  let finalDecision = generateFinalDecision({
    evaluation,
    matchOutcome,
    invoiceTotal: extracted.totalAmount,
    currency: matchOutcome.matchedPo?.currency || currency,
  });

  // Handle atomic PO balance deduction / reversal safely
  let poDeducted = Boolean(existingInvoiceDoc?.poDeducted);
  let poDeductedMinor = existingInvoiceDoc?.poDeductedMinor || 0;
  let appliedToPoId = existingInvoiceDoc?.appliedToPoId || null;

  if (finalDecision.decision === "APPROVED" && matchOutcome.matchedPo) {
    const targetPoId = String(matchOutcome.matchedPo._id);
    if (alreadyDeductedSamePo && poDeductedMinor === totalMinor) {
      // Idempotent: already deducted the exact same amount from the same PO!
    } else {
      if (existingInvoiceDoc?.poDeducted) {
        await reversePriorPoDeduction(existingInvoiceDoc);
        poDeducted = false;
        poDeductedMinor = 0;
        appliedToPoId = null;
      }

      const atomic = await applyAtomicPoDeduction(
        targetPoId,
        totalMinor,
        matchOutcome.matchedPo.currency || currency,
        extracted.items
      );

      if (!atomic.success) {
        // Race condition guard: concurrent approval consumed remaining PO balance
        finalDecision = {
          decision: "REJECTED",
          explanation: `Rejected atomically: concurrent invoice processing consumed remaining balance on PO ${matchOutcome.matchedPo.poNumber}, leaving insufficient balance for ${formatMoney(extracted.totalAmount, currency)}.`,
          recommendedAction:
            "Reject over-billed invoice or request a PO limit increase.",
        };
        const overRule = evaluation.results.find((r) => r.ruleId === "cumulative_over_invoicing");
        if (overRule) {
          overRule.status = "Failed";
          overRule.message = finalDecision.explanation;
        }
      } else {
        poDeducted = true;
        poDeductedMinor = totalMinor;
        appliedToPoId = matchOutcome.matchedPo._id;
      }
    }
  } else if (existingInvoiceDoc?.poDeducted) {
    // No longer approved -> reverse prior deduction
    await reversePriorPoDeduction(existingInvoiceDoc);
    poDeducted = false;
    poDeductedMinor = 0;
    appliedToPoId = null;
  }

  timeline.push(
    step(
      10,
      "Final decision generated",
      "completed",
      `Decision: ${finalDecision.decision}. ${finalDecision.explanation}`
    )
  );

  const invoicePayload = {
    invoiceNumber: extracted.invoiceNumber,
    poNumber: extracted.poNumber,
    vendorId: extracted.vendorId || vendorRecord?.vendorId || null,
    vendorName: extracted.vendorName,
    vendorNormalizedName: normalizeText(extracted.vendorName),
    vendorGSTIN: extracted.vendorGSTIN || null,
    invoiceDate: extracted.invoiceDate ? new Date(extracted.invoiceDate) : null,
    dueDate: extracted.dueDate ? new Date(extracted.dueDate) : null,
    currency: extracted.currency,
    items: extracted.items,
    subtotal: extracted.subtotal,
    taxAmount: extracted.taxAmount,
    totalAmount: extracted.totalAmount,
    subtotalMinor,
    taxMinor,
    totalMinor,
    extractionMeta: extracted.extractionMeta,
    rawExtractedJson,
    extractedText,
    ocrApplied,
    ocrConfidence,
    sourceFileName,
    sourceMimeType,
    sourceFileData,
    documentHash,
    contentFingerprint,
    purchaseOrder: matchOutcome.matchedPo ? matchOutcome.matchedPo._id : null,
    matchedPoNumber: matchOutcome.matchedPo ? matchOutcome.matchedPo.poNumber : null,
    candidatePurchaseOrders: matchOutcome.candidates.map((c) => ({
      poId: c.poId,
      poNumber: c.poNumber,
      vendorName: c.vendorName,
      totalAmount: c.totalAmount,
      remainingAmount: c.remainingAmount,
      currency: c.currency,
      score: c.score,
      matchReason: c.matchReason,
    })),
    decision: finalDecision.decision,
    decisionExplanation: finalDecision.explanation,
    recommendedAction: finalDecision.recommendedAction,
    validationResults: evaluation.results,
    discrepancies: evaluation.discrepancies,
    processingTimeline: timeline,
    tolerancePercentUsed: tolerancePercent,
    poDeducted,
    poDeductedMinor,
    appliedToPoId,
    isSyntheticDemo,
  };

  let savedDoc;
  if (existingInvoiceDoc) {
    Object.assign(existingInvoiceDoc, invoicePayload);
    savedDoc = await existingInvoiceDoc.save();
  } else {
    savedDoc = await Invoice.create(invoicePayload);
  }

  return savedDoc;
}
