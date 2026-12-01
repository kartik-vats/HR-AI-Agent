import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { createCanvas } from "@napi-rs/canvas";
import {
  ExtractedInvoiceData,
  ExtractedPOData,
  ExtractionEngine,
  ExtractionFieldConflict,
  ExtractionFieldUncertainty,
  ExtractionStatus,
  OcrWordConfidence,
} from "../types/domain";
import { sha256Buffer } from "./normalize";
import { inferMimeType } from "./documentExtractor";
import { preprocessImageSelectively } from "./imagePreprocess";
import {
  assessCriticalFieldOcrConfidence,
  runOcrOnImageBuffers,
} from "./ocr";
import {
  classifyTechnicalFailure,
  extractInvoiceWithGemini,
  extractPOWithGemini,
  isGeminiConfigured,
  TechnicalEngineError,
} from "./gemini";
import {
  extractInvoiceWithGroq,
  extractInvoiceWithQwenVision,
  extractPOWithGroq,
  extractPOWithQwenVision,
  isGroqConfigured,
} from "./groq";
import ExtractionCache from "../models/ExtractionCache";

export interface RoutedInvoiceExtractionResult {
  extracted: ExtractedInvoiceData | null;
  rawJson: unknown;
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
  documentHash: string;
  mimeType: string;
  extension: string;
  processingDurationMs: number;
  cacheHit: boolean;
  reviewReasons: string[];
  failureMessage: string | null;
}

export interface RoutedPOExtractionResult {
  purchaseOrders: ExtractedPOData[];
  extractedText: string;
  extractionEngine: ExtractionEngine;
  aiProvider: string | null;
  aiModel: string | null;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  technicalFailures: string[];
  ocrApplied: boolean;
  ocrConfidence: number | null;
  documentHash: string;
  mimeType: string;
  extension: string;
}

function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf(".");
  return idx >= 0 ? fileName.slice(idx + 1).toLowerCase() : "";
}

async function classifyAndRenderPdfPages(buffer: Buffer): Promise<{
  numPages: number;
  machinePages: Array<{ pageNum: number; text: string }>;
  scannedPages: Array<{ pageNum: number; pngBuffer: Buffer }>;
  pageSummary: string[];
}> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableWorker: true,
  } as Parameters<typeof pdfjs.getDocument>[0]);

  const pdfDoc = await loadingTask.promise;
  const machinePages: Array<{ pageNum: number; text: string }> = [];
  const scannedPages: Array<{ pageNum: number; pngBuffer: Buffer }> = [];
  const pageSummary: string[] = [];

  const maxPages = Math.min(pdfDoc.numPages, 12);
  for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const content = await page.getTextContent();
    const strings = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .filter(Boolean);
    const text = strings.join(" ").trim();
    const meaningfulChars = text.replace(/[^a-zA-Z0-9]/g, "").length;

    if (meaningfulChars >= 40) {
      machinePages.push({ pageNum, text });
      pageSummary.push(`Page ${pageNum}: machine-readable text (${meaningfulChars} chars)`);
    } else {
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvasContext: context as unknown as CanvasRenderingContext2D,
        viewport,
        canvas: canvas as unknown as HTMLCanvasElement,
      }).promise;

      scannedPages.push({ pageNum, pngBuffer: canvas.toBuffer("image/png") });
      pageSummary.push(`Page ${pageNum}: scanned/image page (rendered for vision/OCR)`);
    }
  }

  return {
    numPages: pdfDoc.numPages,
    machinePages,
    scannedPages,
    pageSummary,
  };
}

/**
 * Deterministic check for extraction reliability, missing critical fields,
 * and arithmetic consistency WITHOUT mutating extracted values.
 */
export function evaluateExtractionReliability(params: {
  extracted: ExtractedInvoiceData;
  ocrApplied: boolean;
  ocrConfidence: number | null;
  ocrWords: OcrWordConfidence[];
  ocrThreshold: number;
  imageQualityWarnings: string[];
  excessivelyBlurry: boolean;
}): {
  needsReview: boolean;
  reviewReasons: string[];
  uncertainFields: ExtractionFieldUncertainty[];
} {
  const {
    extracted,
    ocrApplied,
    ocrConfidence,
    ocrWords,
    ocrThreshold,
    excessivelyBlurry,
  } = params;

  const reviewReasons: string[] = [];
  const uncertainFields: ExtractionFieldUncertainty[] = [
    ...(extracted.extractionMeta?.uncertainFields || []),
  ];

  if (excessivelyBlurry) {
    reviewReasons.push("Uploaded document is excessively blurry or low resolution; please upload a clearer copy.");
  }

  // Missing critical fields
  const missingCritical: string[] = [];
  if (!extracted.invoiceNumber) missingCritical.push("invoiceNumber");
  if (!extracted.vendorName && !extracted.vendorId) missingCritical.push("vendorName");
  if (!extracted.currency) missingCritical.push("currency");
  if (extracted.totalAmount === null || extracted.totalAmount <= 0) missingCritical.push("totalAmount");
  if (!extracted.items || extracted.items.length === 0) missingCritical.push("lineItems");

  if (missingCritical.length > 0) {
    reviewReasons.push(`Missing or unreadable critical fields: ${missingCritical.join(", ")}`);
    for (const f of missingCritical) {
      if (!uncertainFields.some((u) => u.field === f)) {
        uncertainFields.push({
          field: f,
          reason: "Field could not be reliably read from the document.",
        });
      }
    }
  }

  // AI-reported uncertainty or ambiguous handwritten values
  if (extracted.extractionMeta?.uncertainFields && extracted.extractionMeta.uncertainFields.length > 0) {
    reviewReasons.push(
      `Extraction uncertainty flagged on: ${extracted.extractionMeta.uncertainFields
        .map((u) => u.field)
        .join(", ")}`
    );
  }
  if (extracted.extractionMeta?.ambiguousValues && extracted.extractionMeta.ambiguousValues.length > 0) {
    reviewReasons.push(
      `Ambiguous characters or numbers detected: ${extracted.extractionMeta.ambiguousValues.join("; ")}`
    );
  }

  // OCR confidence checks (only when Tesseract was used)
  if (ocrApplied) {
    if (ocrConfidence === null || ocrConfidence < ocrThreshold) {
      reviewReasons.push(
        `Tesseract OCR confidence (${ocrConfidence ?? "unknown"}%) is below configured threshold (${ocrThreshold}%).`
      );
    }
    const wordAssessment = assessCriticalFieldOcrConfidence(extracted, ocrWords, ocrThreshold);
    for (const low of wordAssessment.lowConfidenceFields) {
      reviewReasons.push(
        `OCR word confidence for "${low.field}" is ${low.confidence}% (below ${low.threshold}%).`
      );
      if (!uncertainFields.some((u) => u.field === low.field)) {
        uncertainFields.push({
          field: low.field,
          reason: `Word-level OCR confidence ${low.confidence}% is below ${low.threshold}%.`,
        });
      }
    }
  }

  // Deterministic arithmetic checks (do NOT mutate extracted values!)
  if (extracted.totalAmount !== null && extracted.items.length > 0) {
    let sumLineTotals = 0;
    let canCheckLineSum = true;
    for (const item of extracted.items) {
      if (item.quantity !== null && item.unitPrice !== null) {
        const expectedLine = Number((item.quantity * item.unitPrice - (item.discount || 0)).toFixed(2));
        if (item.subtotal !== null && item.subtotal !== undefined && Math.abs(item.subtotal - expectedLine) > 0.05) {
          reviewReasons.push(
            `Arithmetic check: "${item.name}" qty (${item.quantity}) × price (${item.unitPrice}) = ${expectedLine}, but subtotal is ${item.subtotal}.`
          );
        }
        sumLineTotals += item.totalPrice ?? expectedLine + (item.taxAmount || 0);
      } else if (item.totalPrice !== null && item.totalPrice !== undefined) {
        sumLineTotals += item.totalPrice;
      } else {
        canCheckLineSum = false;
      }
    }

    if (extracted.subtotal !== null && extracted.taxAmount !== null) {
      const expectedGrand = Number(
        (extracted.subtotal - (extracted.discountAmount || 0) + extracted.taxAmount).toFixed(2)
      );
      if (Math.abs(expectedGrand - extracted.totalAmount) > 0.05) {
        reviewReasons.push(
          `Subtotal (${extracted.subtotal}) - Discount (${extracted.discountAmount || 0}) + Tax (${extracted.taxAmount}) = ${expectedGrand}, which differs from extracted total (${extracted.totalAmount}).`
        );
      }
    } else if (
      canCheckLineSum &&
      extracted.extractionMeta?.taxHandling !== "embedded" &&
      extracted.taxAmount === null &&
      Math.abs(sumLineTotals - extracted.totalAmount) > 0.05
    ) {
      reviewReasons.push(
        `Sum of extracted line items (${Number(sumLineTotals.toFixed(2))}) does not match extracted total (${extracted.totalAmount}).`
      );
    }
  }

  return {
    needsReview: reviewReasons.length > 0,
    reviewReasons,
    uncertainFields,
  };
}

function mergeTwoExtractedInvoices(
  base: ExtractedInvoiceData,
  extra: ExtractedInvoiceData
): ExtractedInvoiceData {
  // Merge without duplicating identical line items
  const existingKeys = new Set(
    base.items.map((it) => `${it.name.toLowerCase()}::${it.quantity}::${it.unitPrice}`)
  );
  const mergedItems = [...base.items];
  for (const it of extra.items) {
    const key = `${it.name.toLowerCase()}::${it.quantity}::${it.unitPrice}`;
    if (!existingKeys.has(key)) {
      mergedItems.push(it);
      existingKeys.add(key);
    }
  }

  return {
    ...base,
    invoiceNumber: base.invoiceNumber || extra.invoiceNumber,
    poNumber: base.poNumber || extra.poNumber,
    vendorId: base.vendorId || extra.vendorId,
    vendorName: base.vendorName || extra.vendorName,
    vendorGSTIN: base.vendorGSTIN || extra.vendorGSTIN,
    invoiceDate: base.invoiceDate || extra.invoiceDate,
    dueDate: base.dueDate || extra.dueDate,
    currency: base.currency || extra.currency,
    items: mergedItems,
    subtotal: base.subtotal ?? extra.subtotal,
    discountAmount: base.discountAmount ?? extra.discountAmount,
    taxAmount: base.taxAmount ?? extra.taxAmount,
    totalAmount: base.totalAmount ?? extra.totalAmount,
    extractionMeta: {
      explicitlyExtracted: Array.from(
        new Set([
          ...(base.extractionMeta.explicitlyExtracted || []),
          ...(extra.extractionMeta.explicitlyExtracted || []),
        ])
      ),
      calculatedOrInferred: Array.from(
        new Set([
          ...(base.extractionMeta.calculatedOrInferred || []),
          ...(extra.extractionMeta.calculatedOrInferred || []),
        ])
      ),
      bundledItemsDetected:
        base.extractionMeta.bundledItemsDetected || extra.extractionMeta.bundledItemsDetected,
      taxHandling: base.extractionMeta.taxHandling !== "none" ? base.extractionMeta.taxHandling : extra.extractionMeta.taxHandling,
      confidenceNotes: [
        ...(base.extractionMeta.confidenceNotes || []),
        ...(extra.extractionMeta.confidenceNotes || []),
      ],
      uncertainFields: [
        ...(base.extractionMeta.uncertainFields || []),
        ...(extra.extractionMeta.uncertainFields || []),
      ],
      ambiguousValues: Array.from(
        new Set([
          ...(base.extractionMeta.ambiguousValues || []),
          ...(extra.extractionMeta.ambiguousValues || []),
        ])
      ),
      supportingReferences: [
        ...(base.extractionMeta.supportingReferences || []),
        ...(extra.extractionMeta.supportingReferences || []),
      ],
    },
  };
}

async function runVisionFallbackChainForImages(params: {
  fileName: string;
  mediaForGemini: Array<{ mimeType: string; buffer: Buffer }>;
  imagesForQwenAndOcr: Array<{ mimeType: string; buffer: Buffer }>;
  preferredEngine?: "gemini" | "qwen_vision" | "tesseract";
  allowFallback: boolean;
  ocrThreshold: number;
}): Promise<{
  extracted: ExtractedInvoiceData | null;
  rawJson: unknown;
  extractedText: string;
  engine: ExtractionEngine;
  aiProvider: string | null;
  aiModel: string | null;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  technicalFailures: string[];
  ocrApplied: boolean;
  ocrConfidence: number | null;
  ocrWords: OcrWordConfidence[];
  schemaFailed: boolean;
  allEnginesFailed: boolean;
}> {
  const order: Array<"gemini" | "qwen_vision" | "tesseract"> = params.preferredEngine
    ? params.allowFallback
      ? [
          params.preferredEngine,
          ...(["gemini", "qwen_vision", "tesseract"] as const).filter(
            (e) => e !== params.preferredEngine
          ),
        ]
      : [params.preferredEngine]
    : ["gemini", "qwen_vision", "tesseract"];

  const technicalFailures: string[] = [];
  let fallbackTriggered = false;
  let fallbackReason: string | null = null;

  for (let i = 0; i < order.length; i++) {
    const engine = order[i];
    if (i > 0) {
      fallbackTriggered = true;
      fallbackReason = technicalFailures.join(" | ");
    }

    if (engine === "gemini") {
      if (!isGeminiConfigured()) {
        technicalFailures.push("Gemini skipped: GEMINI_API_KEY not configured");
        if (!params.allowFallback) break;
        continue;
      }
      try {
        const res = await extractInvoiceWithGemini(params.fileName, params.mediaForGemini);
        return {
          extracted: res.normalized,
          rawJson: res.rawJson,
          extractedText: `[Extracted directly via Gemini multimodal (${res.model})]`,
          engine: "gemini",
          aiProvider: "Google Gemini",
          aiModel: res.model,
          fallbackTriggered,
          fallbackReason,
          technicalFailures,
          ocrApplied: false,
          ocrConfidence: null,
          ocrWords: [],
          schemaFailed: false,
          allEnginesFailed: false,
        };
      } catch (err) {
        if (classifyTechnicalFailure(err)) {
          technicalFailures.push(
            `Gemini technical failure: ${err instanceof Error ? err.message : String(err)}`
          );
          if (!params.allowFallback) break;
          continue;
        }
        // Non-technical failure (e.g., Zod schema / malformed JSON) -> stop and mark Needs Review!
        return {
          extracted: null,
          rawJson: null,
          extractedText: "",
          engine: "gemini",
          aiProvider: "Google Gemini",
          aiModel: null,
          fallbackTriggered,
          fallbackReason,
          technicalFailures: [
            ...technicalFailures,
            `Gemini response validation failed: ${err instanceof Error ? err.message : String(err)}`,
          ],
          ocrApplied: false,
          ocrConfidence: null,
          ocrWords: [],
          schemaFailed: true,
          allEnginesFailed: false,
        };
      }
    }

    if (engine === "qwen_vision") {
      if (!isGroqConfigured()) {
        technicalFailures.push("Qwen Vision skipped: GROQ_API_KEY not configured");
        if (!params.allowFallback) break;
        continue;
      }
      try {
        const res = await extractInvoiceWithQwenVision(
          params.fileName,
          params.imagesForQwenAndOcr
        );
        return {
          extracted: res.normalized,
          rawJson: res.rawJson,
          extractedText: `[Extracted via Groq Qwen Vision (${res.model})]`,
          engine: "qwen_vision",
          aiProvider: "Groq",
          aiModel: res.model,
          fallbackTriggered,
          fallbackReason,
          technicalFailures,
          ocrApplied: false,
          ocrConfidence: null,
          ocrWords: [],
          schemaFailed: false,
          allEnginesFailed: false,
        };
      } catch (err) {
        if (classifyTechnicalFailure(err)) {
          technicalFailures.push(
            `Qwen Vision technical failure: ${err instanceof Error ? err.message : String(err)}`
          );
          if (!params.allowFallback) break;
          continue;
        }
        return {
          extracted: null,
          rawJson: null,
          extractedText: "",
          engine: "qwen_vision",
          aiProvider: "Groq",
          aiModel: null,
          fallbackTriggered,
          fallbackReason,
          technicalFailures: [
            ...technicalFailures,
            `Qwen Vision response validation failed: ${err instanceof Error ? err.message : String(err)}`,
          ],
          ocrApplied: false,
          ocrConfidence: null,
          ocrWords: [],
          schemaFailed: true,
          allEnginesFailed: false,
        };
      }
    }

    if (engine === "tesseract") {
      try {
        const ocr = await runOcrOnImageBuffers(
          params.imagesForQwenAndOcr.map((im) => im.buffer)
        );
        if (!ocr.text || ocr.text.trim().length === 0) {
          technicalFailures.push("Tesseract produced no readable text");
          if (!params.allowFallback) break;
          continue;
        }

        if (isGroqConfigured()) {
          try {
            const groqRes = await extractInvoiceWithGroq(params.fileName, ocr.text);
            return {
              extracted: groqRes.normalized,
              rawJson: groqRes.rawJson,
              extractedText: ocr.text,
              engine: "tesseract",
              aiProvider: "Tesseract.js + Groq",
              aiModel: groqRes.model,
              fallbackTriggered,
              fallbackReason,
              technicalFailures,
              ocrApplied: true,
              ocrConfidence: ocr.confidence,
              ocrWords: ocr.words,
              schemaFailed: false,
              allEnginesFailed: false,
            };
          } catch (groqErr) {
            technicalFailures.push(
              `Groq text structuring after Tesseract failed: ${groqErr instanceof Error ? groqErr.message : String(groqErr)}`
            );
            // Return raw OCR text for manual review rather than losing OCR work
            return {
              extracted: null,
              rawJson: null,
              extractedText: ocr.text,
              engine: "tesseract",
              aiProvider: "Tesseract.js",
              aiModel: "tesseract.js-eng",
              fallbackTriggered,
              fallbackReason,
              technicalFailures,
              ocrApplied: true,
              ocrConfidence: ocr.confidence,
              ocrWords: ocr.words,
              schemaFailed: true,
              allEnginesFailed: false,
            };
          }
        }

        return {
          extracted: null,
          rawJson: null,
          extractedText: ocr.text,
          engine: "tesseract",
          aiProvider: "Tesseract.js",
          aiModel: "tesseract.js-eng",
          fallbackTriggered,
          fallbackReason,
          technicalFailures,
          ocrApplied: true,
          ocrConfidence: ocr.confidence,
          ocrWords: ocr.words,
          schemaFailed: true,
          allEnginesFailed: false,
        };
      } catch (ocrErr) {
        technicalFailures.push(
          `Tesseract OCR technical failure: ${ocrErr instanceof Error ? ocrErr.message : String(ocrErr)}`
        );
      }
    }
  }

  return {
    extracted: null,
    rawJson: null,
    extractedText: "",
    engine: params.preferredEngine || "gemini",
    aiProvider: null,
    aiModel: null,
    fallbackTriggered,
    fallbackReason: technicalFailures.join(" | "),
    technicalFailures,
    ocrApplied: false,
    ocrConfidence: null,
    ocrWords: [],
    schemaFailed: false,
    allEnginesFailed: true,
  };
}

export async function routeAndExtractInvoice(params: {
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
  ocrThreshold?: number;
  forceEngine?: "gemini" | "qwen_vision" | "tesseract" | "text_groq";
  bypassCache?: boolean;
  previousExtraction?: {
    engine: string;
    invoiceNumber: string | null;
    poNumber: string | null;
    vendorName: string | null;
    currency: string | null;
    totalAmount: number | null;
  } | null;
}): Promise<RoutedInvoiceExtractionResult> {
  const startedAt = Date.now();
  const extension = getExtension(params.fileName);
  const mimeType = inferMimeType(params.fileName, params.mimeType);
  const documentHash = sha256Buffer(params.buffer);
  const ocrThreshold = params.ocrThreshold ?? 80;

  // Check SHA-256 extraction cache when not manually overriding engine
  if (!params.bypassCache && !params.forceEngine) {
    const cached = await ExtractionCache.findOne({
      documentHash,
      documentKind: "invoice",
    }).lean();
    if (cached && cached.normalizedData) {
      const extracted = cached.normalizedData as ExtractedInvoiceData;
      const reliability = evaluateExtractionReliability({
        extracted,
        ocrApplied: Boolean(cached.ocrApplied),
        ocrConfidence: cached.ocrConfidence ?? null,
        ocrWords: (cached.ocrWordConfidences || []) as OcrWordConfidence[],
        ocrThreshold,
        imageQualityWarnings: cached.imageQualityWarnings || [],
        excessivelyBlurry: (cached.imageQualityWarnings || []).some((w) =>
          w.toLowerCase().includes("excessively blurry")
        ),
      });

      return {
        extracted,
        rawJson: cached.rawJson,
        extractedText: cached.extractedText || "",
        extractionStatus: reliability.needsReview ? "Needs Review" : "Extracted Successfully",
        extractionEngine: (cached.engine as ExtractionEngine) || "text_groq",
        aiProvider: cached.aiProvider || null,
        aiModel: cached.aiModel || null,
        fallbackTriggered: false,
        fallbackReason: null,
        technicalFailures: [],
        imageQualityWarnings: cached.imageQualityWarnings || [],
        preprocessingApplied: cached.preprocessingSteps || [],
        preprocessedImageData: null,
        uncertainFields: reliability.uncertainFields,
        conflictingFields: [],
        ocrApplied: Boolean(cached.ocrApplied),
        ocrConfidence: cached.ocrConfidence ?? null,
        ocrWordConfidences: (cached.ocrWordConfidences || []) as OcrWordConfidence[],
        pageExtractionSummary: cached.pageExtractionSummary || [],
        documentHash,
        mimeType,
        extension,
        processingDurationMs: Date.now() - startedAt,
        cacheHit: true,
        reviewReasons: reliability.reviewReasons,
        failureMessage: null,
      };
    }
  }

  let extracted: ExtractedInvoiceData | null = null;
  let rawJson: unknown = null;
  let extractedText = "";
  let engine: ExtractionEngine = "text_groq";
  let aiProvider: string | null = null;
  let aiModel: string | null = null;
  let fallbackTriggered = false;
  let fallbackReason: string | null = null;
  let technicalFailures: string[] = [];
  let imageQualityWarnings: string[] = [];
  let preprocessingApplied: string[] = [];
  let preprocessedImageData: string | null = null;
  let excessivelyBlurry = false;
  let ocrApplied = false;
  let ocrConfidence: number | null = null;
  let ocrWordConfidences: OcrWordConfidence[] = [];
  let pageExtractionSummary: string[] = [];
  let schemaFailed = false;
  let allEnginesFailed = false;

  // Route 1: Word / Text documents -> existing text extraction + Groq text model
  if (
    extension === "docx" ||
    extension === "txt" ||
    mimeType.includes("wordprocessingml") ||
    mimeType === "text/plain"
  ) {
    extractedText =
      extension === "docx" || mimeType.includes("wordprocessingml")
        ? (await mammoth.extractRawText({ buffer: params.buffer })).value.trim()
        : params.buffer.toString("utf-8").trim();

    pageExtractionSummary = [`${extension.toUpperCase()}: machine-readable text extraction`];
    engine = "text_groq";
    aiProvider = "Groq";

    try {
      const res = await extractInvoiceWithGroq(params.fileName, extractedText);
      extracted = res.normalized;
      rawJson = res.rawJson;
      aiModel = res.model;
    } catch (err) {
      if (err instanceof TechnicalEngineError && err.isTechnicalFailure) {
        allEnginesFailed = true;
        technicalFailures.push(err.message);
      } else {
        schemaFailed = true;
        technicalFailures.push(
          `Structured validation failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }
  // Route 2: PDF documents -> page-level classification (machine-readable, scanned, or mixed)
  else if (extension === "pdf" || mimeType === "application/pdf") {
    const pdfInfo = await classifyAndRenderPdfPages(params.buffer);
    pageExtractionSummary = pdfInfo.pageSummary;

    const forceMultimodal =
      params.forceEngine === "gemini" ||
      params.forceEngine === "qwen_vision" ||
      params.forceEngine === "tesseract";

    if (pdfInfo.scannedPages.length === 0 && !forceMultimodal) {
      // Pure machine-readable PDF -> Groq text model (no multimodal calls!)
      extractedText = pdfInfo.machinePages.map((p) => p.text).join("\n\n").trim();
      engine = "text_groq";
      aiProvider = "Groq";
      try {
        const res = await extractInvoiceWithGroq(params.fileName, extractedText);
        extracted = res.normalized;
        rawJson = res.rawJson;
        aiModel = res.model;
      } catch (err) {
        if (err instanceof TechnicalEngineError && err.isTechnicalFailure) {
          allEnginesFailed = true;
          technicalFailures.push(err.message);
        } else {
          schemaFailed = true;
          technicalFailures.push(err instanceof Error ? err.message : String(err));
        }
      }
    } else if (pdfInfo.machinePages.length === 0 || forceMultimodal) {
      // Scanned PDF (or user manually requested multimodal on PDF)
      const allPageImages =
        pdfInfo.scannedPages.length > 0
          ? pdfInfo.scannedPages.map((p) => ({ mimeType: "image/png", buffer: p.pngBuffer }))
          : await renderAllPdfPagesToPng(params.buffer);

      const visionRes = await runVisionFallbackChainForImages({
        fileName: params.fileName,
        mediaForGemini: [{ mimeType: "application/pdf", buffer: params.buffer }],
        imagesForQwenAndOcr: allPageImages,
        preferredEngine:
          params.forceEngine && params.forceEngine !== "text_groq"
            ? params.forceEngine
            : "gemini",
        allowFallback: !params.forceEngine,
        ocrThreshold,
      });

      extracted = visionRes.extracted;
      rawJson = visionRes.rawJson;
      extractedText = visionRes.extractedText;
      engine = visionRes.engine;
      aiProvider = visionRes.aiProvider;
      aiModel = visionRes.aiModel;
      fallbackTriggered = visionRes.fallbackTriggered;
      fallbackReason = visionRes.fallbackReason;
      technicalFailures = visionRes.technicalFailures;
      ocrApplied = visionRes.ocrApplied;
      ocrConfidence = visionRes.ocrConfidence;
      ocrWordConfidences = visionRes.ocrWords;
      schemaFailed = visionRes.schemaFailed;
      allEnginesFailed = visionRes.allEnginesFailed;
    } else {
      // MIXED PDF: machine-readable pages -> Groq text; scanned pages -> Multimodal/OCR; merge cleanly!
      engine = "hybrid_pdf";
      const machineText = pdfInfo.machinePages.map((p) => p.text).join("\n\n").trim();
      let textSide: ExtractedInvoiceData | null = null;

      try {
        const groqRes = await extractInvoiceWithGroq(params.fileName, machineText);
        textSide = groqRes.normalized;
        aiProvider = "Groq + Multimodal";
        aiModel = groqRes.model;
      } catch (err) {
        technicalFailures.push(
          `Text page extraction failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }

      const scannedImgs = pdfInfo.scannedPages.map((p) => ({
        mimeType: "image/png",
        buffer: p.pngBuffer,
      }));
      const visionRes = await runVisionFallbackChainForImages({
        fileName: params.fileName,
        mediaForGemini: scannedImgs,
        imagesForQwenAndOcr: scannedImgs,
        preferredEngine: "gemini",
        allowFallback: true,
        ocrThreshold,
      });

      fallbackTriggered = visionRes.fallbackTriggered;
      fallbackReason = visionRes.fallbackReason;
      technicalFailures = [...technicalFailures, ...visionRes.technicalFailures];
      ocrApplied = visionRes.ocrApplied;
      ocrConfidence = visionRes.ocrConfidence;
      ocrWordConfidences = visionRes.ocrWords;

      if (textSide && visionRes.extracted) {
        extracted = mergeTwoExtractedInvoices(textSide, visionRes.extracted);
        rawJson = { machinePages: textSide, scannedPages: visionRes.rawJson };
        extractedText = `${machineText}\n\n--- SCANNED PAGES ---\n${visionRes.extractedText}`;
        aiModel = [aiModel, visionRes.aiModel].filter(Boolean).join(" + ");
      } else if (textSide) {
        extracted = textSide;
        rawJson = textSide;
        extractedText = machineText;
      } else if (visionRes.extracted) {
        extracted = visionRes.extracted;
        rawJson = visionRes.rawJson;
        extractedText = visionRes.extractedText;
      } else {
        allEnginesFailed = visionRes.allEnginesFailed;
        schemaFailed = visionRes.schemaFailed;
      }
    }
  }
  // Route 3: Images (PNG, JPG, JPEG) -> selective Sharp preprocessing + Gemini -> Qwen -> Tesseract
  else if (
    extension === "png" ||
    extension === "jpg" ||
    extension === "jpeg" ||
    mimeType.startsWith("image/")
  ) {
    pageExtractionSummary = [`Image (${extension.toUpperCase()}): multimodal / OCR route`];
    const prep = await preprocessImageSelectively(params.buffer);
    imageQualityWarnings = prep.quality.warnings;
    preprocessingApplied = prep.preprocessingApplied;
    excessivelyBlurry = prep.quality.excessivelyBlurry;
    if (prep.processedBuffer && prep.processedBuffer.length <= 3 * 1024 * 1024) {
      preprocessedImageData = prep.processedBuffer.toString("base64");
    }

    const imgToSend = prep.processedBuffer
      ? [{ mimeType: "image/png", buffer: prep.processedBuffer }]
      : [{ mimeType, buffer: params.buffer }];

    const visionRes = await runVisionFallbackChainForImages({
      fileName: params.fileName,
      mediaForGemini: [{ mimeType, buffer: params.buffer }],
      imagesForQwenAndOcr: imgToSend,
      preferredEngine:
        params.forceEngine && params.forceEngine !== "text_groq"
          ? params.forceEngine
          : "gemini",
      allowFallback: !params.forceEngine,
      ocrThreshold,
    });

    extracted = visionRes.extracted;
    rawJson = visionRes.rawJson;
    extractedText = visionRes.extractedText;
    engine = visionRes.engine;
    aiProvider = visionRes.aiProvider;
    aiModel = visionRes.aiModel;
    fallbackTriggered = visionRes.fallbackTriggered;
    fallbackReason = visionRes.fallbackReason;
    technicalFailures = visionRes.technicalFailures;
    ocrApplied = visionRes.ocrApplied;
    ocrConfidence = visionRes.ocrConfidence;
    ocrWordConfidences = visionRes.ocrWords;
    schemaFailed = visionRes.schemaFailed;
    allEnginesFailed = visionRes.allEnginesFailed;
  } else {
    throw new Error(
      `Unsupported invoice format ".${extension || mimeType}". Supported: PDF, DOCX, TXT, PNG, JPG, JPEG.`
    );
  }

  // Compare conflicts with previous extraction if manually re-extracted
  const conflictingFields: ExtractionFieldConflict[] = [];
  if (extracted && params.previousExtraction) {
    const prev = params.previousExtraction;
    const checks: Array<[string, string | number | null, string | number | null]> = [
      ["invoiceNumber", prev.invoiceNumber, extracted.invoiceNumber],
      ["poNumber", prev.poNumber, extracted.poNumber],
      ["vendorName", prev.vendorName, extracted.vendorName],
      ["currency", prev.currency, extracted.currency],
      ["totalAmount", prev.totalAmount, extracted.totalAmount],
    ];
    for (const [field, oldVal, newVal] of checks) {
      if (oldVal !== null && newVal !== null && String(oldVal) !== String(newVal)) {
        conflictingFields.push({
          field,
          previousValue: oldVal,
          newValue: newVal,
          previousEngine: prev.engine,
          newEngine: engine,
        });
      }
    }
  }

  if (allEnginesFailed && !extracted) {
    return {
      extracted: null,
      rawJson,
      extractedText,
      extractionStatus: "Processing Failed",
      extractionEngine: engine,
      aiProvider,
      aiModel,
      fallbackTriggered,
      fallbackReason,
      technicalFailures,
      imageQualityWarnings,
      preprocessingApplied,
      preprocessedImageData,
      uncertainFields: [],
      conflictingFields,
      ocrApplied,
      ocrConfidence,
      ocrWordConfidences,
      pageExtractionSummary,
      documentHash,
      mimeType,
      extension,
      processingDurationMs: Date.now() - startedAt,
      cacheHit: false,
      reviewReasons: ["All configured extraction engines failed technically."],
      failureMessage:
        technicalFailures.join("; ") ||
        "All extraction engines are currently unavailable. Document preserved for retry.",
    };
  }

  if (!extracted || schemaFailed) {
    return {
      extracted: null,
      rawJson,
      extractedText,
      extractionStatus: "Needs Review",
      extractionEngine: engine,
      aiProvider,
      aiModel,
      fallbackTriggered,
      fallbackReason,
      technicalFailures,
      imageQualityWarnings,
      preprocessingApplied,
      preprocessedImageData,
      uncertainFields: [
        {
          field: "structuredOutput",
          reason: "AI response failed strict schema validation or document was unreadable.",
        },
      ],
      conflictingFields,
      ocrApplied,
      ocrConfidence,
      ocrWordConfidences,
      pageExtractionSummary,
      documentHash,
      mimeType,
      extension,
      processingDurationMs: Date.now() - startedAt,
      cacheHit: false,
      reviewReasons: [
        "Extraction failed schema validation or document content could not be reliably parsed.",
      ],
      failureMessage: null,
    };
  }

  const reliability = evaluateExtractionReliability({
    extracted,
    ocrApplied,
    ocrConfidence,
    ocrWords: ocrWordConfidences,
    ocrThreshold,
    imageQualityWarnings,
    excessivelyBlurry,
  });

  if (conflictingFields.length > 0) {
    reliability.needsReview = true;
    reliability.reviewReasons.push(
      `Manual re-extraction conflicts with previous values on: ${conflictingFields
        .map((c) => c.field)
        .join(", ")}`
    );
  }

  // Save in SHA-256 ExtractionCache
  await ExtractionCache.findOneAndUpdate(
    { documentHash, documentKind: "invoice" },
    {
      $set: {
        engine,
        aiProvider,
        aiModel,
        extractedText,
        rawJson,
        normalizedData: extracted,
        ocrApplied,
        ocrConfidence,
        ocrWordConfidences,
        imageQualityWarnings,
        preprocessingSteps: preprocessingApplied,
        pageExtractionSummary,
      },
    },
    { upsert: true }
  );

  return {
    extracted,
    rawJson,
    extractedText,
    extractionStatus: reliability.needsReview ? "Needs Review" : "Extracted Successfully",
    extractionEngine: engine,
    aiProvider,
    aiModel,
    fallbackTriggered,
    fallbackReason,
    technicalFailures,
    imageQualityWarnings,
    preprocessingApplied,
    preprocessedImageData,
    uncertainFields: reliability.uncertainFields,
    conflictingFields,
    ocrApplied,
    ocrConfidence,
    ocrWordConfidences,
    pageExtractionSummary,
    documentHash,
    mimeType,
    extension,
    processingDurationMs: Date.now() - startedAt,
    cacheHit: false,
    reviewReasons: reliability.reviewReasons,
    failureMessage: null,
  };
}

async function renderAllPdfPagesToPng(
  buffer: Buffer
): Promise<Array<{ mimeType: string; buffer: Buffer }>> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableWorker: true,
  } as Parameters<typeof pdfjs.getDocument>[0]);
  const pdfDoc = await loadingTask.promise;
  const result: Array<{ mimeType: string; buffer: Buffer }> = [];

  const maxPages = Math.min(pdfDoc.numPages, 6);
  for (let p = 1; p <= maxPages; p++) {
    const page = await pdfDoc.getPage(p);
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport,
      canvas: canvas as unknown as HTMLCanvasElement,
    }).promise;
    result.push({ mimeType: "image/png", buffer: canvas.toBuffer("image/png") });
  }
  return result;
}

export async function routeAndExtractPO(params: {
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
}): Promise<RoutedPOExtractionResult> {
  const extension = getExtension(params.fileName);
  const mimeType = inferMimeType(params.fileName, params.mimeType);
  const documentHash = sha256Buffer(params.buffer);

  // Spreadsheets (CSV/XLSX)
  if (
    extension === "csv" ||
    extension === "xlsx" ||
    extension === "xls" ||
    mimeType.includes("spreadsheetml") ||
    mimeType === "text/csv"
  ) {
    const wb = XLSX.read(params.buffer, { type: "buffer" });
    const textParts: string[] = [];
    const allRows: Record<string, unknown>[] = [];
    for (const sName of wb.SheetNames) {
      const sheet = wb.Sheets[sName];
      textParts.push(`Sheet: ${sName}\n${XLSX.utils.sheet_to_csv(sheet)}`);
      allRows.push(...XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null }));
    }
    const text = textParts.join("\n\n").trim();
    const { extractDocumentContent } = await import("./documentExtractor");
    const legacyParsed = await extractDocumentContent(params.buffer, params.fileName, mimeType);
    if (legacyParsed.structuredPOsFromSpreadsheet?.length) {
      return {
        purchaseOrders: legacyParsed.structuredPOsFromSpreadsheet,
        extractedText: text,
        extractionEngine: "spreadsheet",
        aiProvider: null,
        aiModel: null,
        fallbackTriggered: false,
        fallbackReason: null,
        technicalFailures: [],
        ocrApplied: false,
        ocrConfidence: null,
        documentHash,
        mimeType,
        extension,
      };
    }
    const groqRes = await extractPOWithGroq(params.fileName, text);
    return {
      purchaseOrders: [groqRes.normalized],
      extractedText: text,
      extractionEngine: "text_groq",
      aiProvider: "Groq",
      aiModel: groqRes.model,
      fallbackTriggered: false,
      fallbackReason: null,
      technicalFailures: [],
      ocrApplied: false,
      ocrConfidence: null,
      documentHash,
      mimeType,
      extension,
    };
  }

  // DOCX / TXT
  if (
    extension === "docx" ||
    extension === "txt" ||
    mimeType.includes("wordprocessingml") ||
    mimeType === "text/plain"
  ) {
    const text =
      extension === "docx" || mimeType.includes("wordprocessingml")
        ? (await mammoth.extractRawText({ buffer: params.buffer })).value.trim()
        : params.buffer.toString("utf-8").trim();
    const groqRes = await extractPOWithGroq(params.fileName, text);
    return {
      purchaseOrders: [groqRes.normalized],
      extractedText: text,
      extractionEngine: "text_groq",
      aiProvider: "Groq",
      aiModel: groqRes.model,
      fallbackTriggered: false,
      fallbackReason: null,
      technicalFailures: [],
      ocrApplied: false,
      ocrConfidence: null,
      documentHash,
      mimeType,
      extension,
    };
  }

  // PDF
  if (extension === "pdf" || mimeType === "application/pdf") {
    const pdfInfo = await classifyAndRenderPdfPages(params.buffer);
    if (pdfInfo.scannedPages.length === 0) {
      const text = pdfInfo.machinePages.map((p) => p.text).join("\n\n").trim();
      const groqRes = await extractPOWithGroq(params.fileName, text);
      return {
        purchaseOrders: [groqRes.normalized],
        extractedText: text,
        extractionEngine: "text_groq",
        aiProvider: "Groq",
        aiModel: groqRes.model,
        fallbackTriggered: false,
        fallbackReason: null,
        technicalFailures: [],
        ocrApplied: false,
        ocrConfidence: null,
        documentHash,
        mimeType,
        extension,
      };
    }

    const images = pdfInfo.scannedPages.map((p) => ({
      mimeType: "image/png",
      buffer: p.pngBuffer,
    }));
    return await extractPOWithVisionFallback({
      fileName: params.fileName,
      geminiParts: [{ mimeType: "application/pdf", buffer: params.buffer }],
      imageParts: images,
      documentHash,
      mimeType,
      extension,
    });
  }

  // Image
  const prep = await preprocessImageSelectively(params.buffer);
  const imgPart = prep.processedBuffer
    ? [{ mimeType: "image/png", buffer: prep.processedBuffer }]
    : [{ mimeType, buffer: params.buffer }];

  return await extractPOWithVisionFallback({
    fileName: params.fileName,
    geminiParts: [{ mimeType, buffer: params.buffer }],
    imageParts: imgPart,
    documentHash,
    mimeType,
    extension,
  });
}

async function extractPOWithVisionFallback(params: {
  fileName: string;
  geminiParts: Array<{ mimeType: string; buffer: Buffer }>;
  imageParts: Array<{ mimeType: string; buffer: Buffer }>;
  documentHash: string;
  mimeType: string;
  extension: string;
}): Promise<RoutedPOExtractionResult> {
  const failures: string[] = [];

  if (isGeminiConfigured()) {
    try {
      const g = await extractPOWithGemini(params.fileName, params.geminiParts);
      return {
        purchaseOrders: [g.normalized],
        extractedText: `[Extracted via Gemini (${g.model})]`,
        extractionEngine: "gemini",
        aiProvider: "Google Gemini",
        aiModel: g.model,
        fallbackTriggered: false,
        fallbackReason: null,
        technicalFailures: failures,
        ocrApplied: false,
        ocrConfidence: null,
        documentHash: params.documentHash,
        mimeType: params.mimeType,
        extension: params.extension,
      };
    } catch (err) {
      if (!classifyTechnicalFailure(err)) throw err;
      failures.push(`Gemini: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    failures.push("Gemini not configured");
  }

  if (isGroqConfigured()) {
    try {
      const q = await extractPOWithQwenVision(params.fileName, params.imageParts);
      return {
        purchaseOrders: [q.normalized],
        extractedText: `[Extracted via Groq Qwen Vision (${q.model})]`,
        extractionEngine: "qwen_vision",
        aiProvider: "Groq",
        aiModel: q.model,
        fallbackTriggered: true,
        fallbackReason: failures.join(" | "),
        technicalFailures: failures,
        ocrApplied: false,
        ocrConfidence: null,
        documentHash: params.documentHash,
        mimeType: params.mimeType,
        extension: params.extension,
      };
    } catch (err) {
      if (!classifyTechnicalFailure(err)) throw err;
      failures.push(`Qwen Vision: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const ocr = await runOcrOnImageBuffers(params.imageParts.map((p) => p.buffer));
  if (!ocr.text) {
    throw new Error(`All PO extraction engines failed: ${failures.join("; ")}`);
  }
  const groqText = await extractPOWithGroq(params.fileName, ocr.text);
  return {
    purchaseOrders: [groqText.normalized],
    extractedText: ocr.text,
    extractionEngine: "tesseract",
    aiProvider: "Tesseract.js + Groq",
    aiModel: groqText.model,
    fallbackTriggered: true,
    fallbackReason: failures.join(" | "),
    technicalFailures: failures,
    ocrApplied: true,
    ocrConfidence: ocr.confidence,
    documentHash: params.documentHash,
    mimeType: params.mimeType,
    extension: params.extension,
  };
}
