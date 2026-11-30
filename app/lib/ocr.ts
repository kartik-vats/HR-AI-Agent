import { createWorker } from "tesseract.js";

export interface OcrResult {
  text: string;
  confidence: number | null;
}

/**
 * Runs Tesseract.js OCR on one or more PNG/JPG/JPEG image buffers.
 * Creates and terminates a dedicated worker so Next.js serverless/Node routes stay leak-free.
 */
export async function runOcrOnImageBuffers(buffers: Buffer[]): Promise<OcrResult> {
  if (buffers.length === 0) {
    return { text: "", confidence: null };
  }

  const worker = await createWorker("eng");
  try {
    const texts: string[] = [];
    const confidences: number[] = [];

    for (const buf of buffers) {
      const { data } = await worker.recognize(buf);
      if (data.text && data.text.trim()) {
        texts.push(data.text.trim());
      }
      if (typeof data.confidence === "number" && Number.isFinite(data.confidence)) {
        confidences.push(data.confidence);
      }
    }

    const avgConfidence =
      confidences.length > 0
        ? Number((confidences.reduce((a, b) => a + b, 0) / confidences.length).toFixed(1))
        : null;

    return {
      text: texts.join("\n\n--- PAGE BREAK ---\n\n"),
      confidence: avgConfidence,
    };
  } finally {
    await worker.terminate();
  }
}
