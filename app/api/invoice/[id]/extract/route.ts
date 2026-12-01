import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../../../lib/db";
import { reExtractExistingInvoice } from "../../../../lib/processor";

export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await connectDB();
    const { id } = await ctx.params;
    const contentType = req.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = (formData.get("file") || formData.get("doc")) as File | null;
      const engineRaw = formData.get("engine");
      const forceEngine =
        engineRaw === "gemini" ||
        engineRaw === "qwen_vision" ||
        engineRaw === "tesseract" ||
        engineRaw === "text_groq"
          ? engineRaw
          : undefined;

      if (!file) {
        return NextResponse.json(
          { success: false, error: "Please attach a clearer document file." },
          { status: 400 }
        );
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const updated = await reExtractExistingInvoice({
        invoiceId: id,
        forceEngine,
        replacementFile: { buffer, fileName: file.name, mimeType: file.type },
      });
      return NextResponse.json({ success: true, invoice: updated });
    }

    const body = await req.json().catch(() => ({}));
    const forceEngine =
      body.engine === "gemini" ||
      body.engine === "qwen_vision" ||
      body.engine === "tesseract" ||
      body.engine === "text_groq"
        ? body.engine
        : undefined;

    const updated = await reExtractExistingInvoice({
      invoiceId: id,
      forceEngine,
    });

    return NextResponse.json({ success: true, invoice: updated });
  } catch (error) {
    console.error("POST /api/invoice/[id]/extract error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Manual re-extraction failed",
      },
      { status: 500 }
    );
  }
}
