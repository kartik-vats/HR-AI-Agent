import { createWorker } from "tesseract.js";
import { ExtractedInvoiceData, OcrWordConfidence } from "../types/domain";
import { normalizeCode, normalizeText } from "./normalize";

export interface OcrResult {
  text: string;
  confidence: number | null;
  words: OcrWordConfidence[];
}

interface TesseractWordRaw {
  text?: string;
  confidence?: number;
}

interface TesseractLineRaw {
  words?: TesseractWordRaw[];
}

interface TesseractParagraphRaw {
  lines?: TesseractLineRaw[];
}

interface TesseractBlockRaw {
  paragraphs?: TesseractParagraphRaw[];
}

/**
 * Runs Tesseract.js OCR on one or more PNG/JPG/JPEG image buffers.
 * Retrieves both overall document confidence and word-level confidence scores.
 */
export async function runOcrOnImageBuffers(buffers: Buffer[]): Promise<OcrResult> {
  if (buffers.length === 0) {
    return { text: "", confidence: null, words: [] };
  }

  const worker = await createWorker("eng");
  try {
    const texts: string[] = [];
    const confidences: number[] = [];
    const words: OcrWordConfidence[] = [];

    for (const buf of buffers) {
      const { data } = await worker.recognize(buf, {}, { blocks: true });
      if (data.text && data.text.trim()) {
        texts.push(data.text.trim());
      }
      if (typeof data.confidence === "number" && Number.isFinite(data.confidence)) {
        confidences.push(data.confidence);
      }
      const blocks = (data.blocks || []) as unknown as TesseractBlockRaw[];
      for (const b of blocks) {
        for (const p of b.paragraphs || []) {
          for (const l of p.lines || []) {
            for (const w of l.words || []) {
              const t = (w.text || "").trim();
              if (!t) continue;
              words.push({
                text: t,
                confidence: Number((w.confidence ?? 0).toFixed(1)),
                mappedField: null,
              });
            }
          }
        }
      }
    }

    const avgConfidence =
      confidences.length > 0
        ? Number((confidences.reduce((a, b) => a + b, 0) / confidences.length).toFixed(1))
        : null;

    return {
      text: texts.join("\n\n--- PAGE BREAK ---\n\n"),
      confidence: avgConfidence,
      words,
    };
  } finally {
    await worker.terminate();
  }
}

export interface CriticalFieldOcrAssessment {
  fieldConfidences: Record<string, number | null>;
  lowConfidenceFields: Array<{ field: string; confidence: number; threshold: number }>;
  mappedWords: OcrWordConfidence[];
}

/**
 * Maps Tesseract word-level confidences to critical extracted invoice fields
 * so high overall page confidence does not hide garbled critical numbers.
 */
export function assessCriticalFieldOcrConfidence(
  extracted: ExtractedInvoiceData,
  words: OcrWordConfidence[],
  threshold: number
): CriticalFieldOcrAssessment {
  const mappedWords = words.map((w) => ({ ...w }));
  const fieldConfidences: Record<string, number | null> = {
    invoiceNumber: null,
    poNumber: null,
    vendorName: null,
    quantity: null,
    unitPrice: null,
    taxAmount: null,
    totalAmount: null,
  };

  const matchTokens = (target: string | number | null | undefined, fieldName: string): number | null => {
    if (target === null || target === undefined || target === "") return null;
    const rawStr = String(target).trim();
    const tokens = rawStr
      .split(/[\s,]+/)
      .map((t) => normalizeCode(t))
      .filter((t) => t.length >= 1);

    if (tokens.length === 0) return null;

    const matchedConfs: number[] = [];
    for (const w of mappedWords) {
      const normW = normalizeCode(w.text);
      const plainW = normalizeText(w.text);
      const isMatch = tokens.some(
        (tok) =>
          normW === tok ||
          (tok.length >= 3 && (normW.includes(tok) || tok.includes(normW))) ||
          (plainW && plainW === normalizeText(tok))
      );
      if (isMatch) {
        w.mappedField = fieldName;
        matchedConfs.push(w.confidence);
      }
    }

    if (matchedConfs.length === 0) return null;
    return Number(Math.min(...matchedConfs).toFixed(1));
  };

  fieldConfidences.invoiceNumber = matchTokens(extracted.invoiceNumber, "invoiceNumber");
  fieldConfidences.poNumber = matchTokens(extracted.poNumber, "poNumber");
  fieldConfidences.vendorName = matchTokens(extracted.vendorName, "vendorName");
  fieldConfidences.taxAmount = matchTokens(extracted.taxAmount, "taxAmount");
  fieldConfidences.totalAmount = matchTokens(extracted.totalAmount, "totalAmount");

  const qtyConfs = extracted.items
    .map((it) => matchTokens(it.quantity, "quantity"))
    .filter((c): c is number => c !== null);
  fieldConfidences.quantity = qtyConfs.length > 0 ? Math.min(...qtyConfs) : null;

  const priceConfs = extracted.items
    .map((it) => matchTokens(it.unitPrice, "unitPrice"))
    .filter((c): c is number => c !== null);
  fieldConfidences.unitPrice = priceConfs.length > 0 ? Math.min(...priceConfs) : null;

  const lowConfidenceFields: Array<{ field: string; confidence: number; threshold: number }> = [];
  for (const [field, conf] of Object.entries(fieldConfidences)) {
    if (conf !== null && conf < threshold) {
      lowConfidenceFields.push({ field, confidence: conf, threshold });
    }
  }

  return { fieldConfidences, lowConfidenceFields, mappedWords };
}
