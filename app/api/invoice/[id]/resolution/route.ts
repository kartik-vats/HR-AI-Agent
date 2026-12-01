import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../../../lib/db";
import Invoice from "../../../../models/Invoice";
import Vendor from "../../../../models/Vendor";
import { generateResolutionWithGroq } from "../../../../lib/groq";
import { normalizeText } from "../../../../lib/normalize";

export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await connectDB();
    const { id } = await ctx.params;
    const body = await req.json().catch(() => ({}));
    const forceRefresh = Boolean(body.forceRefresh);

    const invoice = await Invoice.findById(id).populate("purchaseOrder");
    if (!invoice) {
      return NextResponse.json(
        { success: false, error: "Invoice not found" },
        { status: 404 }
      );
    }

    if (invoice.decision === "APPROVED") {
      return NextResponse.json(
        {
          success: false,
          error: "AI Resolution Assistant is only intended for Needs Review or Rejected invoices.",
        },
        { status: 400 }
      );
    }

    // Reuse cached resolution unless invalidated or explicitly refreshed
    if (
      !forceRefresh &&
      invoice.resolutionAssistant &&
      !invoice.resolutionAssistant.invalidated
    ) {
      return NextResponse.json({
        success: true,
        resolution: invoice.resolutionAssistant,
        cached: true,
      });
    }

    const vendor = invoice.vendorName
      ? await Vendor.findOne({ normalizedName: normalizeText(invoice.vendorName) }).lean()
      : null;

    const po = invoice.purchaseOrder as unknown as Record<string, unknown> | null;

    const contextPayload = {
      invoice: {
        invoiceNumber: invoice.invoiceNumber,
        poNumber: invoice.poNumber,
        vendorName: invoice.vendorName,
        vendorId: invoice.vendorId,
        invoiceDate: invoice.invoiceDate,
        dueDate: invoice.dueDate,
        originalCurrency: invoice.originalCurrency || invoice.currency,
        subtotal: invoice.subtotal,
        discountAmount: invoice.discountAmount,
        taxAmount: invoice.taxAmount,
        totalAmount: invoice.totalAmount,
        normalizedCurrency: invoice.normalizedCurrency || "INR",
        normalizedTotalAmount: invoice.normalizedTotalAmount,
        exchangeRateUsed: invoice.exchangeRateUsed,
        exchangeRateDate: invoice.exchangeRateDate,
        items: invoice.items,
      },
      matchedPurchaseOrder: po
        ? {
            poNumber: po.poNumber,
            vendorName: po.vendorName,
            currency: po.currency,
            totalAmount: po.totalAmount,
            invoicedAmount: po.invoicedAmount,
            remainingAmount: po.remainingAmount,
            status: po.status,
            items: po.items,
          }
        : null,
      vendor: vendor
        ? {
            vendorId: vendor.vendorId,
            vendorName: vendor.vendorName,
            email: vendor.email,
            approved: vendor.approved,
          }
        : null,
      decision: invoice.decision,
      decisionExplanation: invoice.decisionExplanation,
      extractionStatus: invoice.extractionStatus,
      ocrConfidence: invoice.ocrConfidence,
      uncertainFields: invoice.uncertainFields || [],
      conflictingFields: invoice.conflictingFields || [],
      failedValidationRules: (invoice.validationResults || []).filter(
        (r) => r.status === "Failed" || r.status === "Warning"
      ),
      discrepancies: invoice.discrepancies || [],
    };

    const resolution = await generateResolutionWithGroq(contextPayload);
    invoice.resolutionAssistant = resolution;
    await invoice.save();

    return NextResponse.json({
      success: true,
      resolution,
      cached: false,
    });
  } catch (error) {
    console.error("POST /api/invoice/[id]/resolution error:", error);
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? `AI Resolution service unavailable: ${error.message}`
            : "AI Resolution service unavailable",
      },
      { status: 503 }
    );
  }
}
