import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../../lib/db";
import Invoice from "../../../models/Invoice";
import PurchaseOrder from "../../../models/PurchaseOrder";
import { fromMinor, normalizeCurrency, toMinor } from "../../../lib/money";
import { normalizeCode, normalizeText } from "../../../lib/normalize";
import { applyHumanCorrectionsAndRevalidate } from "../../../lib/processor";
import { getGeminiModelId, isGeminiConfigured } from "../../../lib/gemini";
import { DEFAULT_GROQ_VISION_MODEL, isGroqConfigured } from "../../../lib/groq";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await connectDB();
    const { id } = await ctx.params;

    const [invoice, allPOs] = await Promise.all([
      Invoice.findById(id, { sourceFileData: 0, preprocessedImageData: 0 })
        .populate("purchaseOrder")
        .lean(),
      PurchaseOrder.find(
        {},
        { poNumber: 1, vendorName: 1, totalAmount: 1, remainingAmount: 1, currency: 1, status: 1 }
      )
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    if (!invoice) {
      return NextResponse.json(
        { success: false, error: "Invoice not found" },
        { status: 404 }
      );
    }

    const hasPreviewFile = Boolean(
      await Invoice.exists({ _id: id, sourceFileData: { $ne: null } })
    );

    return NextResponse.json({
      success: true,
      invoice,
      hasPreviewFile,
      availablePOs: allPOs,
      availableEngines: {
        gemini: { configured: isGeminiConfigured(), model: getGeminiModelId() },
        qwenVision: { configured: isGroqConfigured(), model: DEFAULT_GROQ_VISION_MODEL },
        tesseract: { configured: true, model: "tesseract.js-eng" },
      },
    });
  } catch (error) {
    console.error("GET /api/invoice/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch invoice" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await connectDB();
    const { id } = await ctx.params;
    const body = await req.json();

    const updated = await applyHumanCorrectionsAndRevalidate({
      invoiceId: id,
      corrections: body.corrections || {},
      reason: String(body.reason || "Human-in-the-loop manual review"),
      requestedAction: body.requestedAction,
      reviewerNotes: body.reviewerNotes,
    });

    return NextResponse.json({
      success: true,
      invoice: updated,
    });
  } catch (error) {
    console.error("PATCH /api/invoice/[id] error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to save corrections",
      },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await connectDB();
    const { id } = await ctx.params;

    const invoice = await Invoice.findById(id);
    if (!invoice) {
      return NextResponse.json(
        { success: false, error: "Invoice not found" },
        { status: 404 }
      );
    }

    if (invoice.poDeducted && invoice.appliedToPoId && invoice.poDeductedMinor > 0) {
      const po = await PurchaseOrder.findById(invoice.appliedToPoId);
      if (po) {
        const currency = normalizeCurrency(po.currency);
        const totalMinor = po.totalMinor || toMinor(po.totalAmount, currency);
        const newInvoicedMinor = Math.max(0, (po.invoicedMinor || 0) - invoice.poDeductedMinor);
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

        if (Array.isArray(invoice.items) && Array.isArray(po.items)) {
          for (const invItem of invoice.items) {
            if (!invItem.quantity) continue;
            const poItem = po.items.find(
              (pi: { itemId?: string | null; name: string }) =>
                (invItem.itemId &&
                  pi.itemId &&
                  normalizeCode(invItem.itemId) === normalizeCode(pi.itemId)) ||
                normalizeText(invItem.name) === normalizeText(pi.name)
            );
            if (poItem) {
              poItem.invoicedQuantity = Math.max(
                0,
                (poItem.invoicedQuantity || 0) - invItem.quantity
              );
            }
          }
        }
        await po.save();
      }
    }

    await Invoice.findByIdAndDelete(id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/invoice/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete invoice" },
      { status: 500 }
    );
  }
}
