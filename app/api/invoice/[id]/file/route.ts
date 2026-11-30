import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../../../lib/db";
import Invoice from "../../../../models/Invoice";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await connectDB();
    const { id } = await ctx.params;

    const invoice = await Invoice.findById(id, {
      sourceFileData: 1,
      sourceMimeType: 1,
      sourceFileName: 1,
    }).lean();

    if (!invoice || !invoice.sourceFileData) {
      return NextResponse.json(
        { success: false, error: "Document preview not available" },
        { status: 404 }
      );
    }

    const buffer = Buffer.from(invoice.sourceFileData, "base64");
    const mimeType = invoice.sourceMimeType || "application/octet-stream";

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Disposition": `inline; filename="${encodeURIComponent(invoice.sourceFileName || "invoice")}"`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    console.error("GET /api/invoice/[id]/file error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load file preview" },
      { status: 500 }
    );
  }
}
