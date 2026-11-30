import { NextRequest, NextResponse } from "next/server";
import { extractDocumentContent } from "../../../lib/documentExtractor";
import { extractInvoiceWithGroq } from "../../../lib/groq";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = (formData.get("file") || formData.get("doc")) as File | null;

    if (!file) {
      return NextResponse.json(
        { success: false, error: "No invoice file uploaded" },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const extracted = await extractDocumentContent(buffer, file.name, file.type);

    if (!extracted.text) {
      return NextResponse.json(
        { success: false, error: "Could not extract readable text from uploaded file" },
        { status: 422 }
      );
    }

    const parseAI = formData.get("ai") !== "false";
    let aiExtraction: unknown = null;
    if (parseAI) {
      const { normalized } = await extractInvoiceWithGroq(file.name, extracted.text);
      aiExtraction = normalized;
    }

    return NextResponse.json({
      success: true,
      fileName: file.name,
      mimeType: extracted.mimeType,
      documentHash: extracted.documentHash,
      ocrApplied: extracted.ocrApplied,
      ocrConfidence: extracted.ocrConfidence,
      text: extracted.text,
      extracted: aiExtraction,
    });
  } catch (error) {
    console.error("POST /api/invoice/extract error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to extract invoice",
      },
      { status: 500 }
    );
  }
}
