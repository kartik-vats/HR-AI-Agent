import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../../lib/db";
import PurchaseOrder from "../../../models/PurchaseOrder";
import Invoice from "../../../models/Invoice";
import { fromMinor, normalizeCurrency, toMinor } from "../../../lib/money";
import { normalizeText } from "../../../lib/normalize";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await connectDB();
    const { id } = await ctx.params;

    const po = await PurchaseOrder.findById(id).lean();
    if (!po) {
      return NextResponse.json(
        { success: false, error: "Purchase Order not found" },
        { status: 404 }
      );
    }

    const linkedInvoices = await Invoice.find(
      { purchaseOrder: po._id },
      { sourceFileData: 0 }
    )
      .sort({ createdAt: -1 })
      .lean();

    return NextResponse.json({
      success: true,
      purchaseOrder: po,
      linkedInvoices,
    });
  } catch (error) {
    console.error("GET /api/po/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch purchase order" },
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

    const existing = await PurchaseOrder.findById(id);
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Purchase Order not found" },
        { status: 404 }
      );
    }

    const currency = normalizeCurrency(body.currency || existing.currency || "INR");

    if (typeof body.poNumber === "string" && body.poNumber.trim()) {
      existing.poNumber = body.poNumber.trim();
    }
    if (typeof body.vendorName === "string" && body.vendorName.trim()) {
      existing.vendorName = body.vendorName.trim();
      existing.vendorNormalizedName = normalizeText(body.vendorName);
    }
    if (body.vendorId !== undefined) {
      existing.vendorId = body.vendorId ? String(body.vendorId).trim() : null;
    }
    if (body.poDate !== undefined) {
      existing.poDate = body.poDate ? new Date(body.poDate) : null;
    }
    existing.currency = currency;

    if (Array.isArray(body.items)) {
      existing.items = body.items.map((it: Record<string, unknown>) => {
        const qty = Number(it.orderedQuantity ?? it.quantity ?? 0) || 0;
        const unitPrice = Number(it.unitPrice ?? 0) || 0;
        const subtotal = Number((qty * unitPrice).toFixed(2));
        const totalPrice =
          it.totalPrice !== undefined && it.totalPrice !== null
            ? Number(it.totalPrice)
            : subtotal;
        return {
          itemId: it.itemId ? String(it.itemId).trim() : null,
          name: String(it.name || "Item").trim(),
          description: it.description ? String(it.description).trim() : null,
          hsnCode: it.hsnCode ? String(it.hsnCode).trim() : null,
          unit: it.unit ? String(it.unit).trim() : null,
          orderedQuantity: qty,
          invoicedQuantity: Number(it.invoicedQuantity ?? 0) || 0,
          unitPrice,
          taxRate: it.taxRate !== undefined && it.taxRate !== null ? Number(it.taxRate) : null,
          taxAmount: it.taxAmount !== undefined && it.taxAmount !== null ? Number(it.taxAmount) : null,
          subtotal,
          totalPrice,
          unitPriceMinor: toMinor(unitPrice, currency),
          totalPriceMinor: toMinor(totalPrice, currency),
        };
      });
    }

    if (body.subtotal !== undefined) existing.subtotal = Number(body.subtotal) || 0;
    if (body.taxAmount !== undefined) existing.taxAmount = Number(body.taxAmount) || 0;
    if (body.totalAmount !== undefined) existing.totalAmount = Number(body.totalAmount) || 0;

    const totalMinor = toMinor(existing.totalAmount, currency);
    const invoicedMinor = existing.invoicedMinor ?? toMinor(existing.invoicedAmount || 0, currency);
    const remainingMinor = Math.max(0, totalMinor - invoicedMinor);

    existing.subtotalMinor = toMinor(existing.subtotal || 0, currency);
    existing.taxMinor = toMinor(existing.taxAmount || 0, currency);
    existing.totalMinor = totalMinor;
    existing.invoicedMinor = invoicedMinor;
    existing.remainingMinor = remainingMinor;
    existing.remainingAmount = fromMinor(remainingMinor, currency);
    existing.status =
      invoicedMinor <= 0
        ? "Open"
        : invoicedMinor >= totalMinor
          ? "Fully Invoiced"
          : "Partially Invoiced";

    await existing.save();
    return NextResponse.json({ success: true, purchaseOrder: existing });
  } catch (error) {
    console.error("PATCH /api/po/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update purchase order" },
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
    const deleted = await PurchaseOrder.findByIdAndDelete(id);
    if (!deleted) {
      return NextResponse.json(
        { success: false, error: "Purchase Order not found" },
        { status: 404 }
      );
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/po/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete purchase order" },
      { status: 500 }
    );
  }
}
