import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../lib/db";
import PurchaseOrder from "../../models/PurchaseOrder";
import Invoice from "../../models/Invoice";
import { normalizeCurrency, toMinor, fromMinor } from "../../lib/money";
import { normalizeText } from "../../lib/normalize";

export const runtime = "nodejs";

function normalizePOInput(raw: Record<string, unknown>) {
  const currency = normalizeCurrency(String(raw.currency || "INR"));
  const rawItems = Array.isArray(raw.items) ? raw.items : [];

  const items = rawItems.map((it: Record<string, unknown>) => {
    const qty = Number(it.orderedQuantity ?? it.quantity ?? 0) || 0;
    const unitPrice = Number(it.unitPrice ?? 0) || 0;
    const subtotal =
      it.subtotal !== null && it.subtotal !== undefined
        ? Number(it.subtotal)
        : Number((qty * unitPrice).toFixed(2));
    const taxAmount =
      it.taxAmount !== null && it.taxAmount !== undefined ? Number(it.taxAmount) : null;
    const totalPrice =
      it.totalPrice !== null && it.totalPrice !== undefined
        ? Number(it.totalPrice)
        : it.totalAmount !== null && it.totalAmount !== undefined
          ? Number(it.totalAmount)
          : Number((subtotal + (taxAmount || 0)).toFixed(2));

    return {
      itemId: it.itemId ? String(it.itemId).trim() : null,
      name: String(it.name || it.description || "Item").trim(),
      description: it.description ? String(it.description).trim() : null,
      hsnCode: it.hsnCode ? String(it.hsnCode).trim() : null,
      unit: it.unit ? String(it.unit).trim() : null,
      orderedQuantity: qty,
      invoicedQuantity: Number(it.invoicedQuantity ?? 0) || 0,
      unitPrice,
      taxRate: it.taxRate !== null && it.taxRate !== undefined ? Number(it.taxRate) : null,
      taxAmount,
      subtotal,
      totalPrice,
      unitPriceMinor: toMinor(unitPrice, currency),
      totalPriceMinor: toMinor(totalPrice, currency),
    };
  });

  const computedSubtotal = Number(
    items.reduce((s, it) => s + (it.subtotal ?? 0), 0).toFixed(2)
  );
  const subtotal =
    raw.subtotal !== null && raw.subtotal !== undefined
      ? Number(raw.subtotal)
      : computedSubtotal;
  const taxAmount =
    raw.taxAmount !== null && raw.taxAmount !== undefined ? Number(raw.taxAmount) : 0;
  const totalAmount =
    raw.totalAmount !== null && raw.totalAmount !== undefined
      ? Number(raw.totalAmount)
      : Number((subtotal + taxAmount).toFixed(2));

  const invoicedAmount = Number(raw.invoicedAmount ?? 0) || 0;
  const totalMinor = toMinor(totalAmount, currency);
  const invoicedMinor = toMinor(invoicedAmount, currency);
  const remainingMinor = Math.max(0, totalMinor - invoicedMinor);
  const remainingAmount = fromMinor(remainingMinor, currency);

  const status: "Open" | "Partially Invoiced" | "Fully Invoiced" =
    invoicedMinor <= 0
      ? "Open"
      : invoicedMinor >= totalMinor
        ? "Fully Invoiced"
        : "Partially Invoiced";

  const vendorName = String(raw.vendorName || "Unknown Vendor").trim();

  return {
    poNumber: String(raw.poNumber || `PO-${Date.now().toString(36).toUpperCase()}`).trim(),
    vendorId: raw.vendorId ? String(raw.vendorId).trim() : null,
    vendorName,
    vendorNormalizedName: normalizeText(vendorName),
    vendorGSTIN: raw.vendorGSTIN ? String(raw.vendorGSTIN).trim() : null,
    poDate: raw.poDate ? new Date(String(raw.poDate)) : null,
    deliveryDate: raw.deliveryDate ? new Date(String(raw.deliveryDate)) : null,
    currency,
    items,
    subtotal,
    taxAmount,
    totalAmount,
    invoicedAmount,
    remainingAmount,
    subtotalMinor: toMinor(subtotal, currency),
    taxMinor: toMinor(taxAmount, currency),
    totalMinor,
    invoicedMinor,
    remainingMinor,
    status,
    sourceFileName: raw.sourceFileName ? String(raw.sourceFileName) : null,
    sourceMimeType: raw.sourceMimeType ? String(raw.sourceMimeType) : null,
    extractedText: raw.extractedText ? String(raw.extractedText) : null,
    extractedJson: raw.extractedJson ?? null,
    documentHash: raw.documentHash ? String(raw.documentHash) : null,
  };
}

export async function GET(req: NextRequest) {
  try {
    await connectDB();
    const { searchParams } = new URL(req.url);
    const search = (searchParams.get("search") || "").trim();
    const status = searchParams.get("status") || "all";

    const query: Record<string, unknown> = {};
    if (status && status !== "all") {
      query.status = status;
    }
    if (search) {
      query.$or = [
        { poNumber: { $regex: search, $options: "i" } },
        { vendorName: { $regex: search, $options: "i" } },
        { vendorId: { $regex: search, $options: "i" } },
      ];
    }

    const [pos, linkedInvoices] = await Promise.all([
      PurchaseOrder.find(query).sort({ createdAt: -1 }).lean(),
      Invoice.find(
        { purchaseOrder: { $ne: null } },
        { purchaseOrder: 1, invoiceNumber: 1, totalAmount: 1, currency: 1, decision: 1 }
      ).lean(),
    ]);

    const invoiceMap = new Map<string, typeof linkedInvoices>();
    for (const inv of linkedInvoices) {
      const key = String(inv.purchaseOrder);
      const list = invoiceMap.get(key) || [];
      list.push(inv);
      invoiceMap.set(key, list);
    }

    const enriched = pos.map((po) => ({
      ...po,
      linkedInvoices: invoiceMap.get(String(po._id)) || [],
    }));

    return NextResponse.json({ success: true, purchaseOrders: enriched });
  } catch (error) {
    console.error("GET /api/po error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch purchase orders" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await connectDB();
    const body = await req.json();
    const list = Array.isArray(body.purchaseOrders)
      ? body.purchaseOrders
      : Array.isArray(body.documents)
        ? body.documents.map((d: Record<string, unknown>) => ({
            ...(typeof d.data === "object" && d.data ? d.data : d),
            sourceFileName: d.name,
            extractedText: d.text,
          }))
        : [body];

    const created: unknown[] = [];
    const errors: Array<{ poNumber?: string; error: string }> = [];

    for (const raw of list) {
      const normalized = normalizePOInput(raw as Record<string, unknown>);
      const existing = await PurchaseOrder.findOne({ poNumber: normalized.poNumber });
      if (existing) {
        errors.push({
          poNumber: normalized.poNumber,
          error: `Purchase Order "${normalized.poNumber}" already exists`,
        });
        continue;
      }
      const saved = await PurchaseOrder.create(normalized);
      created.push(saved);
    }

    if (created.length === 0 && errors.length > 0) {
      return NextResponse.json(
        { success: false, error: errors[0].error, errors },
        { status: 409 }
      );
    }

    return NextResponse.json(
      { success: true, purchaseOrders: created, errors },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/po error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to save purchase order(s)" },
      { status: 500 }
    );
  }
}
