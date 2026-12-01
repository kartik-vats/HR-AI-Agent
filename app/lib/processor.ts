import Invoice from "../models/Invoice";
import PurchaseOrder from "../models/PurchaseOrder";
import Settings from "../models/Settings";
import Vendor from "../models/Vendor";
import {
  CorrectionHistoryEntry,
  ExtractedInvoiceData,
  ExtractionEngine,
  ExtractionFieldConflict,
  ExtractionFieldUncertainty,
  ExtractionStatus,
  OcrWordConfidence,
  ProcessingTimelineStep,
  TimelineStepStatus,
} from "../types/domain";
import { convertAmountDecimal, getExchangeRate } from "./currency";
import { generateFinalDecision } from "./decision";
import { routeAndExtractInvoice } from "./extractionRouter";
import { validateAndNormalizeExtractedInvoice } from "./groq";
import { matchInvoiceToPurchaseOrders, POComparable } from "./matching";
import { formatMoney, fromMinor, normalizeCurrency, toMinor } from "./money";
import {
  computeContentFingerprint,
  normalizeCode,
  normalizeText,
  sha256String,
} from "./normalize";
import {
  CrossCurrencyContext,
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

export async function getSystemSettings() {
  const settings = await Settings.findOne({ key: "default" }).lean();
  if (!settings) {
    const created = await Settings.create({
      key: "default",
      amountTolerancePercent: 2,
      ocrConfidenceThreshold: 80,
      requireVendorApproval: false,
      baseCurrency: "INR",
    });
    return created.toObject();
  }
  return {
    amountTolerancePercent: settings.amountTolerancePercent ?? 2,
    ocrConfidenceThreshold: settings.ocrConfidenceThreshold ?? 80,
    requireVendorApproval: settings.requireVendorApproval ?? false,
    baseCurrency: settings.baseCurrency || "INR",
  };
}

export async function reversePriorPoDeduction(invoiceDoc: {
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
    const currency = normalizeCurrency(po.currency);
    const totalMinor = po.totalMinor || toMinor(po.totalAmount, currency);
    const newInvoicedMinor = Math.max(0, (po.invoicedMinor || 0) - invoiceDoc.poDeductedMinor);
    const newRemainingMinor = Math.max(0, totalMinor - newInvoicedMinor);

    po.invoicedMinor = newInvoicedMinor;
    po.remainingMinor = newRemainingMinor;
    po.invoicedAmount = fromMinor(newInvoicedMinor, currency);
    po.remainingAmount = fromMinor(newRemainingMinor, currency);
    po.status =
      newInvoicedMinor <= 0
        ? "Open"
        : newInvoicedMinor >= totalMinor
          ? "Fully Invoiced"
          : "Partially Invoiced";

    if (Array.isArray(invoiceDoc.items) && Array.isArray(po.items)) {
      for (const invItem of invoiceDoc.items) {
        if (!invItem.quantity) continue;
        const matchedItem = po.items.find(
          (pi: { itemId?: string | null; name: string }) =>
            (invItem.itemId &&
              pi.itemId &&
              normalizeCode(invItem.itemId) === normalizeCode(pi.itemId)) ||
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
  deductMinorInPoCurrency: number,
  poCurrency: string,
  invoiceItems: Array<{ name: string; itemId?: string | null; quantity?: number | null }>
): Promise<{ success: boolean; updatedPo: POComparable | null }> {
  const factor = normalizeCurrency(poCurrency) === "JPY" ? 1 : 100;

  const updated = await PurchaseOrder.findOneAndUpdate(
    {
      _id: poId,
      $expr: {
        $lte: [{ $add: ["$invoicedMinor", deductMinorInPoCurrency] }, "$totalMinor"],
      },
    },
    [
      {
        $set: {
          invoicedMinor: { $add: ["$invoicedMinor", deductMinorInPoCurrency] },
          remainingMinor: {
            $max: [
              0,
              {
                $subtract: [
                  "$totalMinor",
                  { $add: ["$invoicedMinor", deductMinorInPoCurrency] },
                ],
              },
            ],
          },
          invoicedAmount: {
            $round: [
              { $divide: [{ $add: ["$invoicedMinor", deductMinorInPoCurrency] }, factor] },
              2,
            ],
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
                          { $add: ["$invoicedMinor", deductMinorInPoCurrency] },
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
              { $gte: [{ $add: ["$invoicedMinor", deductMinorInPoCurrency] }, "$totalMinor"] },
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

  if (Array.isArray(invoiceItems) && Array.isArray(updated.items)) {
    let changed = false;
    for (const invItem of invoiceItems) {
      if (!invItem.quantity) continue;
      const poItem = updated.items.find(
        (pi: { itemId?: string | null; name: string }) =>
          (invItem.itemId &&
            pi.itemId &&
            normalizeCode(invItem.itemId) === normalizeCode(pi.itemId)) ||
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
  forceEngine?: "gemini" | "qwen_vision" | "tesseract" | "text_groq";
  bypassCache?: boolean;
}

export async function processNewInvoiceUpload(input: ProcessUploadedInvoiceInput) {
  const settings = await getSystemSettings();
  const routed = await routeAndExtractInvoice({
    buffer: input.fileBuffer,
    fileName: input.fileName,
    mimeType: input.mimeType,
    ocrThreshold: settings.ocrConfidenceThreshold,
    forceEngine: input.forceEngine,
    bypassCache: input.bypassCache,
  });

  const sourceFileData =
    input.fileBuffer.length <= 4 * 1024 * 1024
      ? input.fileBuffer.toString("base64")
      : null;

  const timeline: ProcessingTimelineStep[] = [
    step(
      1,
      "Document uploaded",
      "completed",
      `Type: ${routed.extension.toUpperCase()} (${routed.mimeType}), file "${input.fileName}" (${(input.fileBuffer.length / 1024).toFixed(1)} KB).`
    ),
    step(
      2,
      "Document classification & preprocessing",
      "completed",
      [
        routed.pageExtractionSummary.join("; ") || "Standard extraction route",
        routed.preprocessingApplied.length > 0
          ? `Preprocessing: ${routed.preprocessingApplied.join(", ")}`
          : "Preprocessing: none needed",
        routed.imageQualityWarnings.length > 0
          ? `Warnings: ${routed.imageQualityWarnings.join("; ")}`
          : null,
      ]
        .filter(Boolean)
        .join(" | ")
    ),
    step(
      3,
      "Extraction engine & fallback routing",
      routed.extractionStatus === "Processing Failed" ? "failed" : "completed",
      [
        `Engine: ${routed.extractionEngine}`,
        routed.aiProvider ? `Provider: ${routed.aiProvider}` : null,
        routed.aiModel ? `Model: ${routed.aiModel}` : null,
        routed.ocrApplied
          ? `Tesseract OCR confidence: ${routed.ocrConfidence ?? "N/A"}%`
          : "Tesseract OCR not used",
        routed.fallbackTriggered
          ? `Fallback triggered (${routed.fallbackReason})`
          : "Primary route succeeded",
        routed.cacheHit ? "SHA-256 extraction cache hit" : null,
      ]
        .filter(Boolean)
        .join(" · ")
    ),
  ];

  // If all extraction engines failed technically, preserve document as Processing Failed
  if (routed.extractionStatus === "Processing Failed" || !routed.extracted) {
    const isFailed = routed.extractionStatus === "Processing Failed";
    timeline.push(
      step(
        4,
        "Extraction reliability & schema validation",
        "failed",
        routed.failureMessage || routed.reviewReasons.join("; ")
      ),
      step(
        5,
        "Final extraction status",
        "failed",
        `Status: ${routed.extractionStatus} (${routed.processingDurationMs} ms). Document preserved for retry or manual entry.`
      )
    );

    const savedFailed = await Invoice.create({
      sourceFileName: input.fileName,
      sourceMimeType: routed.mimeType,
      sourceFileData,
      preprocessedImageData: routed.preprocessedImageData,
      documentHash: routed.documentHash,
      extractedText: routed.extractedText,
      rawExtractedJson: routed.rawJson,
      extractionStatus: routed.extractionStatus,
      extractionEngine: routed.extractionEngine,
      aiProvider: routed.aiProvider,
      aiModel: routed.aiModel,
      fallbackTriggered: routed.fallbackTriggered,
      fallbackReason: routed.fallbackReason,
      technicalFailures: routed.technicalFailures,
      imageQualityWarnings: routed.imageQualityWarnings,
      preprocessingApplied: routed.preprocessingApplied,
      uncertainFields: routed.uncertainFields,
      conflictingFields: routed.conflictingFields,
      ocrApplied: routed.ocrApplied,
      ocrConfidence: routed.ocrConfidence,
      ocrWordConfidences: routed.ocrWordConfidences,
      pageExtractionSummary: routed.pageExtractionSummary,
      processingDurationMs: routed.processingDurationMs,
      decision: "NEEDS_REVIEW",
      decisionExplanation:
        routed.failureMessage ||
        "Extraction failed or produced unreadable/invalid structured data. Review and retry or edit manually.",
      recommendedAction: isFailed
        ? "Retry extraction when the API service recovers, try another engine, or enter fields manually."
        : "Review the extracted text/image, correct fields manually, or upload a clearer copy.",
      processingTimeline: timeline,
      tolerancePercentUsed: settings.amountTolerancePercent,
      isSyntheticDemo: Boolean(input.isSyntheticDemo),
    });

    return savedFailed;
  }

  timeline.push(
    step(
      4,
      "Extraction reliability & schema check",
      routed.reviewReasons.length > 0 ? "failed" : "completed",
      routed.reviewReasons.length > 0
        ? `Flagged for Needs Review (${routed.processingDurationMs} ms): ${routed.reviewReasons.join(" | ")}`
        : `Zod schema & extraction reliability checks passed (${routed.processingDurationMs} ms).`
    )
  );

  return await evaluateAndSaveInvoice({
    existingInvoiceDoc: null,
    extracted: routed.extracted,
    rawExtractedJson: routed.rawJson,
    extractedText: routed.extractedText,
    extractionStatus: routed.extractionStatus,
    extractionEngine: routed.extractionEngine,
    aiProvider: routed.aiProvider,
    aiModel: routed.aiModel,
    fallbackTriggered: routed.fallbackTriggered,
    fallbackReason: routed.fallbackReason,
    technicalFailures: routed.technicalFailures,
    imageQualityWarnings: routed.imageQualityWarnings,
    preprocessingApplied: routed.preprocessingApplied,
    preprocessedImageData: routed.preprocessedImageData,
    uncertainFields: routed.uncertainFields,
    conflictingFields: routed.conflictingFields,
    ocrApplied: routed.ocrApplied,
    ocrConfidence: routed.ocrConfidence,
    ocrWordConfidences: routed.ocrWordConfidences,
    pageExtractionSummary: routed.pageExtractionSummary,
    processingDurationMs: routed.processingDurationMs,
    reviewReasons: routed.reviewReasons,
    sourceFileName: input.fileName,
    sourceMimeType: routed.mimeType,
    sourceFileData,
    documentHash: routed.documentHash,
    timelinePrefix: timeline,
    isSyntheticDemo: Boolean(input.isSyntheticDemo),
  });
}

export async function reExtractExistingInvoice(params: {
  invoiceId: string;
  forceEngine?: "gemini" | "qwen_vision" | "tesseract" | "text_groq";
  replacementFile?: { buffer: Buffer; fileName: string; mimeType?: string };
}) {
  const existing = await Invoice.findById(params.invoiceId);
  if (!existing) throw new Error("Invoice not found");

  const settings = await getSystemSettings();

  let fileBuffer: Buffer;
  let fileName: string;
  let mimeType: string;

  if (params.replacementFile) {
    fileBuffer = params.replacementFile.buffer;
    fileName = params.replacementFile.fileName;
    mimeType = params.replacementFile.mimeType || "application/octet-stream";
  } else if (existing.sourceFileData) {
    fileBuffer = Buffer.from(existing.sourceFileData, "base64");
    fileName = existing.sourceFileName || "invoice";
    mimeType = existing.sourceMimeType || "application/octet-stream";
  } else {
    throw new Error("Original document binary is not stored for re-extraction.");
  }

  const routed = await routeAndExtractInvoice({
    buffer: fileBuffer,
    fileName,
    mimeType,
    ocrThreshold: settings.ocrConfidenceThreshold,
    forceEngine: params.forceEngine,
    bypassCache: true,
    previousExtraction: existing.invoiceNumber || existing.totalAmount
      ? {
          engine: existing.extractionEngine || "previous",
          invoiceNumber: existing.invoiceNumber ?? null,
          poNumber: existing.poNumber ?? null,
          vendorName: existing.vendorName ?? null,
          currency: existing.currency ?? null,
          totalAmount: existing.totalAmount ?? null,
        }
      : null,
  });

  const timeline: ProcessingTimelineStep[] = [
    step(
      1,
      "Document reloaded",
      "completed",
      `Re-extracting "${fileName}"${params.forceEngine ? ` using ${params.forceEngine}` : ""}.`
    ),
    step(
      2,
      "Preprocessing & classification",
      "completed",
      routed.pageExtractionSummary.join("; ") || "Processed"
    ),
    step(
      3,
      "Manual/Retry extraction",
      routed.extractionStatus === "Processing Failed" ? "failed" : "completed",
      `Engine: ${routed.extractionEngine} (${routed.aiModel || "local"}) in ${routed.processingDurationMs} ms`
    ),
  ];

  // If previously manually verified and conflicts detected, DO NOT silently overwrite verified fields!
  if (existing.manualReviewCompleted && routed.conflictingFields.length > 0 && routed.extracted) {
    existing.conflictingFields = routed.conflictingFields;
    existing.uncertainFields = [
      ...(existing.uncertainFields || []),
      ...routed.conflictingFields.map((c) => ({
        field: c.field,
        reason: `New extraction (${c.newEngine}) returned "${c.newValue}" vs verified "${c.previousValue}".`,
      })),
    ];
    existing.processingTimeline = [
      ...(existing.processingTimeline || []),
      step(
        existing.processingTimeline.length + 1,
        "Manual extraction conflict detected",
        "failed",
        `Preserved manually verified values; detected conflicts on: ${routed.conflictingFields
          .map((c) => c.field)
          .join(", ")}`
      ),
    ];
    await existing.save();
    return existing;
  }

  if (!routed.extracted) {
    existing.extractionStatus = routed.extractionStatus;
    existing.technicalFailures = routed.technicalFailures;
    existing.fallbackTriggered = routed.fallbackTriggered;
    existing.fallbackReason = routed.fallbackReason;
    existing.processingTimeline = [...(existing.processingTimeline || []), ...timeline];
    if (params.replacementFile && fileBuffer.length <= 4 * 1024 * 1024) {
      existing.sourceFileData = fileBuffer.toString("base64");
      existing.sourceFileName = fileName;
      existing.sourceMimeType = routed.mimeType;
      existing.documentHash = routed.documentHash;
    }
    await existing.save();
    return existing;
  }

  return await evaluateAndSaveInvoice({
    existingInvoiceDoc: existing,
    extracted: routed.extracted,
    rawExtractedJson: routed.rawJson,
    extractedText: routed.extractedText,
    extractionStatus: routed.extractionStatus,
    extractionEngine: routed.extractionEngine,
    aiProvider: routed.aiProvider,
    aiModel: routed.aiModel,
    fallbackTriggered: routed.fallbackTriggered,
    fallbackReason: routed.fallbackReason,
    technicalFailures: routed.technicalFailures,
    imageQualityWarnings: routed.imageQualityWarnings,
    preprocessingApplied: routed.preprocessingApplied,
    preprocessedImageData: routed.preprocessedImageData,
    uncertainFields: routed.uncertainFields,
    conflictingFields: routed.conflictingFields,
    ocrApplied: routed.ocrApplied,
    ocrConfidence: routed.ocrConfidence,
    ocrWordConfidences: routed.ocrWordConfidences,
    pageExtractionSummary: routed.pageExtractionSummary,
    processingDurationMs: routed.processingDurationMs,
    reviewReasons: routed.reviewReasons,
    sourceFileName: fileName,
    sourceMimeType: routed.mimeType,
    sourceFileData:
      params.replacementFile && fileBuffer.length <= 4 * 1024 * 1024
        ? fileBuffer.toString("base64")
        : existing.sourceFileData || null,
    documentHash: routed.documentHash,
    timelinePrefix: timeline,
    isSyntheticDemo: Boolean(existing.isSyntheticDemo),
    manualReviewCompleted: false,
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
      "Document reloaded",
      "completed",
      `Loaded stored invoice "${existing.sourceFileName || existing.invoiceNumber || invoiceId}".`
    ),
    step(
      2,
      "Text & AI extraction reused",
      "completed",
      `Reused ${existing.extractionEngine || "stored"} extraction (${existing.aiModel || "stored"}).`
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
        invoiceDate: existing.invoiceDate
          ? new Date(existing.invoiceDate).toISOString().slice(0, 10)
          : null,
        dueDate: existing.dueDate
          ? new Date(existing.dueDate).toISOString().slice(0, 10)
          : null,
        currency: existing.currency || null,
        items: (existing.items || []).map((it) => ({
          itemId: it.itemId || null,
          name: String(it.name || "Item"),
          description: it.description || null,
          hsnCode: it.hsnCode || null,
          unit: it.unit || null,
          quantity: typeof it.quantity === "number" ? it.quantity : null,
          unitPrice: typeof it.unitPrice === "number" ? it.unitPrice : null,
          discount: typeof it.discount === "number" ? it.discount : null,
          taxRate: typeof it.taxRate === "number" ? it.taxRate : null,
          taxAmount: typeof it.taxAmount === "number" ? it.taxAmount : null,
          subtotal: typeof it.subtotal === "number" ? it.subtotal : null,
          totalPrice: typeof it.totalPrice === "number" ? it.totalPrice : null,
          isBundled: Boolean(it.isBundled),
          isHandwritten: Boolean(it.isHandwritten),
        })),
        subtotal: typeof existing.subtotal === "number" ? existing.subtotal : null,
        discountAmount: typeof existing.discountAmount === "number" ? existing.discountAmount : null,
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
    extractionStatus: existing.extractionStatus || "Extracted Successfully",
    extractionEngine: (existing.extractionEngine as ExtractionEngine) || "text_groq",
    aiProvider: existing.aiProvider || null,
    aiModel: existing.aiModel || null,
    fallbackTriggered: Boolean(existing.fallbackTriggered),
    fallbackReason: existing.fallbackReason || null,
    technicalFailures: existing.technicalFailures || [],
    imageQualityWarnings: existing.imageQualityWarnings || [],
    preprocessingApplied: existing.preprocessingApplied || [],
    preprocessedImageData: existing.preprocessedImageData || null,
    uncertainFields: (existing.uncertainFields || []) as ExtractionFieldUncertainty[],
    conflictingFields: (existing.conflictingFields || []) as ExtractionFieldConflict[],
    ocrApplied: Boolean(existing.ocrApplied),
    ocrConfidence: existing.ocrConfidence ?? null,
    ocrWordConfidences: (existing.ocrWordConfidences || []) as OcrWordConfidence[],
    pageExtractionSummary: existing.pageExtractionSummary || [],
    processingDurationMs: existing.processingDurationMs ?? null,
    reviewReasons: [],
    sourceFileName: existing.sourceFileName || "invoice",
    sourceMimeType: existing.sourceMimeType || "application/octet-stream",
    sourceFileData: existing.sourceFileData || null,
    documentHash:
      existing.documentHash || sha256String(existing.extractedText || String(existing._id)),
    timelinePrefix: timeline,
    isSyntheticDemo: Boolean(existing.isSyntheticDemo),
    manualReviewCompleted: Boolean(existing.manualReviewCompleted),
  });
}

export async function applyHumanCorrectionsAndRevalidate(params: {
  invoiceId: string;
  corrections: Partial<{
    invoiceNumber: string | null;
    poNumber: string | null;
    vendorName: string | null;
    vendorId: string | null;
    invoiceDate: string | null;
    dueDate: string | null;
    currency: string | null;
    subtotal: number | null;
    discountAmount: number | null;
    taxAmount: number | null;
    totalAmount: number | null;
    items: ExtractedInvoiceData["items"];
  }>;
  reason: string;
  requestedAction?: "revalidate" | "approve" | "reject";
  reviewerNotes?: string;
}) {
  const existing = await Invoice.findById(params.invoiceId);
  if (!existing) throw new Error("Invoice not found");

  const previousSnapshot = {
    invoiceNumber: existing.invoiceNumber ?? null,
    poNumber: existing.poNumber ?? null,
    vendorName: existing.vendorName ?? null,
    vendorId: existing.vendorId ?? null,
    currency: existing.currency ?? null,
    subtotal: existing.subtotal ?? null,
    discountAmount: existing.discountAmount ?? null,
    taxAmount: existing.taxAmount ?? null,
    totalAmount: existing.totalAmount ?? null,
  };
  const previousDecision = existing.decision;

  const merged: ExtractedInvoiceData = {
    documentType: "invoice",
    invoiceNumber:
      params.corrections.invoiceNumber !== undefined
        ? params.corrections.invoiceNumber
        : existing.invoiceNumber ?? null,
    poNumber:
      params.corrections.poNumber !== undefined
        ? params.corrections.poNumber
        : existing.poNumber ?? null,
    vendorId:
      params.corrections.vendorId !== undefined
        ? params.corrections.vendorId
        : existing.vendorId ?? null,
    vendorName:
      params.corrections.vendorName !== undefined
        ? params.corrections.vendorName
        : existing.vendorName ?? null,
    vendorGSTIN: existing.vendorGSTIN ?? null,
    invoiceDate:
      params.corrections.invoiceDate !== undefined
        ? params.corrections.invoiceDate
        : existing.invoiceDate
          ? new Date(existing.invoiceDate).toISOString().slice(0, 10)
          : null,
    dueDate:
      params.corrections.dueDate !== undefined
        ? params.corrections.dueDate
        : existing.dueDate
          ? new Date(existing.dueDate).toISOString().slice(0, 10)
          : null,
    currency:
      params.corrections.currency !== undefined
        ? params.corrections.currency
          ? normalizeCurrency(params.corrections.currency)
          : null
        : existing.currency ?? null,
    items: params.corrections.items ?? (existing.items as ExtractedInvoiceData["items"]) ?? [],
    subtotal:
      params.corrections.subtotal !== undefined
        ? params.corrections.subtotal
        : existing.subtotal ?? null,
    discountAmount:
      params.corrections.discountAmount !== undefined
        ? params.corrections.discountAmount
        : existing.discountAmount ?? null,
    taxAmount:
      params.corrections.taxAmount !== undefined
        ? params.corrections.taxAmount
        : existing.taxAmount ?? null,
    totalAmount:
      params.corrections.totalAmount !== undefined
        ? params.corrections.totalAmount
        : existing.totalAmount ?? null,
    extractionMeta: existing.extractionMeta || {
      explicitlyExtracted: [],
      calculatedOrInferred: [],
      bundledItemsDetected: false,
      taxHandling: "none",
      confidenceNotes: [],
    },
  };

  // Update rawExtractedJson & clear invalidated AI resolution cache
  existing.rawExtractedJson = merged;
  if (existing.resolutionAssistant) {
    existing.resolutionAssistant = {
      ...existing.resolutionAssistant,
      invalidated: true,
    };
  }

  const timeline: ProcessingTimelineStep[] = [
    ...(existing.processingTimeline || []),
    step(
      (existing.processingTimeline?.length || 0) + 1,
      "Human review & correction applied",
      "completed",
      `Correction reason: ${params.reason || "Manual review"}. Action: ${params.requestedAction || "revalidate"}.`
    ),
  ];

  const updated = await evaluateAndSaveInvoice({
    existingInvoiceDoc: existing,
    extracted: merged,
    rawExtractedJson: merged,
    extractedText: existing.extractedText || "",
    extractionStatus: "Manually Verified",
    extractionEngine: (existing.extractionEngine as ExtractionEngine) || "manual",
    aiProvider: existing.aiProvider || null,
    aiModel: existing.aiModel || null,
    fallbackTriggered: Boolean(existing.fallbackTriggered),
    fallbackReason: existing.fallbackReason || null,
    technicalFailures: existing.technicalFailures || [],
    imageQualityWarnings: existing.imageQualityWarnings || [],
    preprocessingApplied: existing.preprocessingApplied || [],
    preprocessedImageData: existing.preprocessedImageData || null,
    uncertainFields: [],
    conflictingFields: [],
    ocrApplied: Boolean(existing.ocrApplied),
    ocrConfidence: existing.ocrConfidence ?? null,
    ocrWordConfidences: (existing.ocrWordConfidences || []) as OcrWordConfidence[],
    pageExtractionSummary: existing.pageExtractionSummary || [],
    processingDurationMs: existing.processingDurationMs ?? null,
    reviewReasons: [],
    sourceFileName: existing.sourceFileName || "invoice",
    sourceMimeType: existing.sourceMimeType || "application/octet-stream",
    sourceFileData: existing.sourceFileData || null,
    documentHash:
      existing.documentHash || sha256String(existing.extractedText || String(existing._id)),
    timelinePrefix: timeline,
    isSyntheticDemo: Boolean(existing.isSyntheticDemo),
    manualReviewCompleted: true,
    requestedOverride: params.requestedAction === "reject" ? "reject" : undefined,
    reviewerNotes: params.reviewerNotes,
  });

  const entry: CorrectionHistoryEntry = {
    timestamp: new Date().toISOString(),
    originalValues: previousSnapshot,
    correctedValues: {
      invoiceNumber: merged.invoiceNumber,
      poNumber: merged.poNumber,
      vendorName: merged.vendorName,
      vendorId: merged.vendorId,
      currency: merged.currency,
      subtotal: merged.subtotal,
      discountAmount: merged.discountAmount,
      taxAmount: merged.taxAmount,
      totalAmount: merged.totalAmount,
    },
    reason: params.reason || "Manual correction",
    previousDecision,
    updatedDecision: updated.decision,
    originalExtractionMethod: existing.extractionEngine || "unknown",
    manualVerificationStatus: "Manually Verified",
  };

  updated.correctionHistory = [...(updated.correctionHistory || []), entry];
  updated.manuallyVerifiedAt = new Date();
  if (params.reviewerNotes) updated.manualReviewerNotes = params.reviewerNotes;
  await updated.save();

  return updated;
}

export async function evaluateAndSaveInvoice(params: {
  existingInvoiceDoc: InstanceType<typeof Invoice> | null;
  extracted: ExtractedInvoiceData;
  rawExtractedJson: unknown;
  extractedText: string;
  extractionStatus: ExtractionStatus;
  extractionEngine: ExtractionEngine;
  aiProvider: string | null;
  aiModel: string | null;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  technicalFailures: string[];
  imageQualityWarnings: string[];
  preprocessingApplied: string[];
  preprocessedImageData: string | null;
  uncertainFields: ExtractionFieldUncertainty[];
  conflictingFields: ExtractionFieldConflict[];
  ocrApplied: boolean;
  ocrConfidence: number | null;
  ocrWordConfidences: OcrWordConfidence[];
  pageExtractionSummary: string[];
  processingDurationMs: number | null;
  reviewReasons: string[];
  sourceFileName: string;
  sourceMimeType: string;
  sourceFileData: string | null;
  documentHash: string;
  timelinePrefix: ProcessingTimelineStep[];
  isSyntheticDemo: boolean;
  manualReviewCompleted?: boolean;
  requestedOverride?: "reject";
  reviewerNotes?: string;
}) {
  const {
    existingInvoiceDoc,
    extracted,
    rawExtractedJson,
    extractedText,
    extractionStatus,
    extractionEngine,
    aiProvider,
    aiModel,
    fallbackTriggered,
    fallbackReason,
    technicalFailures,
    imageQualityWarnings,
    preprocessingApplied,
    preprocessedImageData,
    uncertainFields,
    conflictingFields,
    ocrApplied,
    ocrConfidence,
    ocrWordConfidences,
    pageExtractionSummary,
    processingDurationMs,
    reviewReasons,
    sourceFileName,
    sourceMimeType,
    sourceFileData,
    documentHash,
    timelinePrefix,
    isSyntheticDemo,
    manualReviewCompleted = false,
    requestedOverride,
    reviewerNotes,
  } = params;

  const timeline = [...timelinePrefix];
  const settings = await getSystemSettings();
  const baseCurrency = normalizeCurrency(settings.baseCurrency || "INR");
  const origCurrency = extracted.currency ? normalizeCurrency(extracted.currency) : null;
  const calcCurrency = origCurrency || baseCurrency;

  const subtotalMinor = toMinor(extracted.subtotal ?? 0, calcCurrency);
  const taxMinor = toMinor(extracted.taxAmount ?? 0, calcCurrency);
  const totalMinor = toMinor(extracted.totalAmount ?? 0, calcCurrency);

  const contentFingerprint = computeContentFingerprint({
    vendorName: extracted.vendorName,
    invoiceNumber: extracted.invoiceNumber,
    invoiceDate: extracted.invoiceDate,
    totalMinor,
    items: extracted.items,
  });

  // Historical FX rate to normalize into baseCurrency (INR)
  let exchangeRateUsed: number | null = origCurrency === baseCurrency ? 1 : null;
  let exchangeRateDate: string | null = extracted.invoiceDate || new Date().toISOString().slice(0, 10);
  let exchangeRateProvider: string | null = origCurrency === baseCurrency ? "identity" : null;
  let exchangeRateIsStale = false;
  let normalizedTotalAmount: number | null =
    origCurrency === baseCurrency ? extracted.totalAmount : null;

  if (origCurrency && origCurrency !== baseCurrency) {
    const fxToBase = await getExchangeRate({
      fromCurrency: origCurrency,
      toCurrency: baseCurrency,
      date: extracted.invoiceDate,
    });
    if (fxToBase) {
      exchangeRateUsed = fxToBase.rate;
      exchangeRateDate = fxToBase.effectiveDate;
      exchangeRateProvider = fxToBase.provider;
      exchangeRateIsStale = fxToBase.isStale;
      normalizedTotalAmount =
        extracted.totalAmount !== null
          ? convertAmountDecimal(extracted.totalAmount, fxToBase.rate)
          : null;
    }
  }

  const normalizedTotalMinor = toMinor(normalizedTotalAmount ?? 0, baseCurrency);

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
      currency: origCurrency,
      totalAmount: extracted.totalAmount,
      totalMinor,
      items: extracted.items,
    },
    allPOs
  );

  // Cross-currency lookup to PO currency if matched PO has a different currency
  let crossCurrency: CrossCurrencyContext | null = null;
  if (matchOutcome.matchedPo && origCurrency) {
    const poCurr = normalizeCurrency(matchOutcome.matchedPo.currency);
    if (origCurrency !== poCurr) {
      const fxToPo = await getExchangeRate({
        fromCurrency: origCurrency,
        toCurrency: poCurr,
        date: extracted.invoiceDate,
      });
      crossCurrency = {
        invoiceCurrency: origCurrency,
        poCurrency: poCurr,
        rateToPoCurrency: fxToPo?.rate ?? null,
        effectiveDate: fxToPo?.effectiveDate ?? null,
        provider: fxToPo?.provider ?? null,
        isStale: fxToPo?.isStale ?? false,
        rateUnavailable: !fxToPo,
      };
    }
  }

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
    ocrConfidenceThreshold: settings.ocrConfidenceThreshold,
    extractedTextLength: extractedText.length,
    vendorRecord,
    requireVendorApproval: settings.requireVendorApproval,
    existingInvoices,
    matchOutcome,
    tolerancePercent: settings.amountTolerancePercent,
    priorDeductedMinorOnMatchedPo,
    extractionUncertainties: uncertainFields,
    extractionConflicts: conflictingFields,
    extractionReviewReasons: reviewReasons,
    manualReviewCompleted,
    crossCurrency,
  });

  timeline.push(
    step(
      timeline.length + 1,
      "Purchase order matched",
      matchOutcome.matchedPo ? "completed" : "failed",
      matchOutcome.explanation
    )
  );

  const failedFin = evaluation.results.filter((r) => r.status === "Failed").length;
  const warnFin = evaluation.results.filter((r) => r.status === "Warning").length;
  timeline.push(
    step(
      timeline.length + 1,
      "Financial & FX rules evaluated",
      failedFin > 0 ? "failed" : "completed",
      `Evaluated ${evaluation.results.length} deterministic rules (${failedFin} failed, ${warnFin} warning, tolerance ${settings.amountTolerancePercent}%).`
    )
  );

  let finalDecision =
    requestedOverride === "reject"
      ? {
          decision: "REJECTED" as const,
          explanation: `Manually rejected by reviewer${reviewerNotes ? `: ${reviewerNotes}` : "."}`,
          recommendedAction: "Notify vendor regarding manual rejection.",
        }
      : generateFinalDecision({
          evaluation,
          matchOutcome,
          invoiceTotal:
            evaluation.convertedTotalInPoCurrency ?? extracted.totalAmount,
          currency: matchOutcome.matchedPo?.currency || calcCurrency,
        });

  const deductMinorInPoCurrency =
    evaluation.convertedTotalMinorInPoCurrency ?? totalMinor;

  let poDeducted = Boolean(existingInvoiceDoc?.poDeducted);
  let poDeductedMinor = existingInvoiceDoc?.poDeductedMinor || 0;
  let appliedToPoId = existingInvoiceDoc?.appliedToPoId || null;

  if (finalDecision.decision === "APPROVED" && matchOutcome.matchedPo) {
    const targetPoId = String(matchOutcome.matchedPo._id);
    if (alreadyDeductedSamePo && poDeductedMinor === deductMinorInPoCurrency) {
      // Idempotent reprocessing: do not deduct twice!
    } else {
      if (existingInvoiceDoc?.poDeducted) {
        await reversePriorPoDeduction(existingInvoiceDoc);
        poDeducted = false;
        poDeductedMinor = 0;
        appliedToPoId = null;
      }

      const atomic = await applyAtomicPoDeduction(
        targetPoId,
        deductMinorInPoCurrency,
        matchOutcome.matchedPo.currency || calcCurrency,
        extracted.items
      );

      if (!atomic.success) {
        finalDecision = {
          decision: "REJECTED",
          explanation: `Rejected atomically: concurrent approval consumed remaining balance on PO ${matchOutcome.matchedPo.poNumber}, leaving insufficient balance for ${formatMoney(evaluation.convertedTotalInPoCurrency ?? extracted.totalAmount, matchOutcome.matchedPo.currency)}.`,
          recommendedAction:
            "Reject over-billed invoice or request a PO limit increase.",
        };
        const overRule = evaluation.results.find(
          (r) => r.ruleId === "cumulative_over_invoicing"
        );
        if (overRule) {
          overRule.status = "Failed";
          overRule.message = finalDecision.explanation;
        }
      } else {
        poDeducted = true;
        poDeductedMinor = deductMinorInPoCurrency;
        appliedToPoId = matchOutcome.matchedPo._id;
      }
    }
  } else if (existingInvoiceDoc?.poDeducted) {
    await reversePriorPoDeduction(existingInvoiceDoc);
    poDeducted = false;
    poDeductedMinor = 0;
    appliedToPoId = null;
  }

  // Recompute payment balance safely without altering existing recorded payments
  const existingPaidAmount = existingInvoiceDoc?.totalPaidAmount || 0;
  const existingPaidMinor = existingInvoiceDoc?.totalPaidMinor || toMinor(existingPaidAmount, calcCurrency);
  const payableMinor = Math.max(0, totalMinor - existingPaidMinor);
  const payableAmount = fromMinor(payableMinor, calcCurrency);
  const paymentStatus: "Unpaid" | "Partially Paid" | "Paid" =
    existingPaidMinor <= 0
      ? "Unpaid"
      : payableMinor <= 0
        ? "Paid"
        : "Partially Paid";

  timeline.push(
    step(
      timeline.length + 1,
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
    currency: origCurrency,
    originalCurrency: origCurrency,
    normalizedCurrency: baseCurrency,
    normalizedTotalAmount,
    normalizedTotalMinor,
    exchangeRateUsed,
    exchangeRateDate,
    exchangeRateProvider,
    exchangeRateIsStale,
    items: extracted.items,
    subtotal: extracted.subtotal,
    discountAmount: extracted.discountAmount ?? null,
    taxAmount: extracted.taxAmount,
    totalAmount: extracted.totalAmount,
    subtotalMinor,
    taxMinor,
    totalMinor,
    extractionMeta: extracted.extractionMeta,
    rawExtractedJson,
    extractedText,
    extractionStatus:
      manualReviewCompleted
        ? "Manually Verified"
        : finalDecision.decision === "NEEDS_REVIEW" && extractionStatus === "Extracted Successfully"
          ? extractionStatus
          : extractionStatus,
    extractionEngine,
    aiProvider,
    aiModel,
    fallbackTriggered,
    fallbackReason,
    technicalFailures,
    imageQualityWarnings,
    preprocessingApplied,
    preprocessedImageData,
    uncertainFields,
    conflictingFields,
    ocrApplied,
    ocrConfidence,
    ocrWordConfidences,
    pageExtractionSummary,
    processingDurationMs,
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
    tolerancePercentUsed: settings.amountTolerancePercent,
    poDeducted,
    poDeductedMinor,
    appliedToPoId,
    manualReviewCompleted,
    paymentStatus,
    totalPaidAmount: existingPaidAmount,
    totalPaidMinor: existingPaidMinor,
    remainingPayableAmount: payableAmount,
    remainingPayableMinor: payableMinor,
    isSyntheticDemo,
  };

  if (existingInvoiceDoc) {
    Object.assign(existingInvoiceDoc, invoicePayload);
    return await existingInvoiceDoc.save();
  }
  return await Invoice.create(invoicePayload);
}
