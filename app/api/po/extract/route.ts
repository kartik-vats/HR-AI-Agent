import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../../lib/db";
import PurchaseOrder from "../../../models/PurchaseOrder";
import { routeAndExtractPO } from "../../../lib/extractionRouter";
import { convertAmountDecimal, getExchangeRate } from "../../../lib/currency";
import { fromMinor, normalizeCurrency, toMinor } from "../../../lib/money";
import { normalizeText } from "../../../lib/normalize";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    await connectDB();
    const formData = await req.formData();
    const files = [
      ...formData.getAll("files"),
      ...formData.getAll("file"),
      ...formData.getAll("doc"),
    ].filter((f): f is File => f instanceof File);

    if (files.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Please upload at least one PO file (PDF, DOCX, Image, CSV, or XLSX).",
        },
        { status: 400 }
      );
    }

    const shouldSave = formData.get("save") !== "false";
    const results: Array<{
      fileName: string;
      success: boolean;
      ocrApplied?: boolean;
      extractionEngine?: string;
      purchaseOrders?: unknown[];
      error?: string;
    }> = [];

    for (const file of files) {
      try {
        const buffer = Buffer.from(await file.arrayBuffer());
        const routed = await routeAndExtractPO({
          buffer,
          fileName: file.name,
          mimeType: file.type,
        });

        const savedOrParsed: unknown[] = [];

        for (const poData of routed.purchaseOrders) {
          const currency = normalizeCurrency(poData.currency || "INR");
          const items = (poData.items || []).map((it) => {
            const qty = it.orderedQuantity ?? 0;
            const price = it.unitPrice ?? 0;
            const sub = it.subtotal ?? Number((qty * price).toFixed(2));
            const total = it.totalPrice ?? Number((sub + (it.taxAmount || 0)).toFixed(2));
            return {
              itemId: it.itemId,
              name: it.name,
              description: it.description ?? null,
              hsnCode: it.hsnCode ?? null,
              unit: it.unit ?? null,
              orderedQuantity: qty,
              deliveredQuantity: it.deliveredQuantity ?? null,
              invoicedQuantity: 0,
              unitPrice: price,
              taxRate: it.taxRate ?? null,
              taxAmount: it.taxAmount ?? null,
              subtotal: sub,
              totalPrice: total,
              unitPriceMinor: toMinor(price, currency),
              totalPriceMinor: toMinor(total, currency),
            };
          });

          const computedSub = Number(
            items.reduce((s, i) => s + (i.subtotal ?? 0), 0).toFixed(2)
          );
          const subtotal = poData.subtotal ?? computedSub;
          const taxAmount = poData.taxAmount ?? 0;
          const totalAmount =
            poData.totalAmount ?? Number((subtotal + taxAmount).toFixed(2));
          const totalMinor = toMinor(totalAmount, currency);
          const vendorName = poData.vendorName || "Unknown Vendor";
          const poNumber =
            poData.poNumber || `PO-${Date.now().toString(36).toUpperCase()}`;

          // Normalize into INR for consistent reporting
          let normalizedTotalAmount: number | null =
            currency === "INR" ? totalAmount : null;
          let exchangeRateUsed: number | null = currency === "INR" ? 1 : null;
          let exchangeRateDate: string | null =
            poData.poDate || new Date().toISOString().slice(0, 10);
          let exchangeRateProvider: string | null =
            currency === "INR" ? "identity" : null;

          if (currency !== "INR") {
            const fx = await getExchangeRate({
              fromCurrency: currency,
              toCurrency: "INR",
              date: poData.poDate,
            });
            if (fx) {
              exchangeRateUsed = fx.rate;
              exchangeRateDate = fx.effectiveDate;
              exchangeRateProvider = fx.provider;
              normalizedTotalAmount = convertAmountDecimal(totalAmount, fx.rate);
            }
          }

          const hasDeliveryInfo = items.some(
            (i) => i.deliveredQuantity !== null && i.deliveredQuantity !== undefined
          );
          const deliveryStatus:
            | "Unknown"
            | "Pending"
            | "Partially Fulfilled"
            | "Completed" = !hasDeliveryInfo
            ? "Unknown"
            : items.every((i) => (i.deliveredQuantity ?? 0) >= i.orderedQuantity)
              ? "Completed"
              : items.some((i) => (i.deliveredQuantity ?? 0) > 0)
                ? "Partially Fulfilled"
                : "Pending";

          const record = {
            poNumber,
            vendorId: poData.vendorId,
            vendorName,
            vendorNormalizedName: normalizeText(vendorName),
            vendorGSTIN: poData.vendorGSTIN ?? null,
            poDate: poData.poDate ? new Date(poData.poDate) : null,
            deliveryDate: poData.deliveryDate ? new Date(poData.deliveryDate) : null,
            currency,
            originalCurrency: currency,
            normalizedCurrency: "INR",
            normalizedTotalAmount,
            exchangeRateUsed,
            exchangeRateDate,
            exchangeRateProvider,
            items,
            subtotal,
            taxAmount,
            totalAmount,
            invoicedAmount: 0,
            remainingAmount: fromMinor(totalMinor, currency),
            subtotalMinor: toMinor(subtotal, currency),
            taxMinor: toMinor(taxAmount, currency),
            totalMinor,
            invoicedMinor: 0,
            remainingMinor: totalMinor,
            status: "Open" as const,
            deliveryStatus,
            sourceFileName: file.name,
            sourceMimeType: routed.mimeType,
            extractedText: routed.extractedText,
            extractedJson: poData,
            documentHash: routed.documentHash,
          };

          if (shouldSave) {
            const existing = await PurchaseOrder.findOne({ poNumber });
            if (existing) {
              throw new Error(`PO number "${poNumber}" already exists in the database.`);
            }
            const created = await PurchaseOrder.create(record);
            savedOrParsed.push(created);
          } else {
            savedOrParsed.push(record);
          }
        }

        results.push({
          fileName: file.name,
          success: true,
          ocrApplied: routed.ocrApplied,
          extractionEngine: routed.extractionEngine,
          purchaseOrders: savedOrParsed,
        });
      } catch (err) {
        results.push({
          fileName: file.name,
          success: false,
          error: err instanceof Error ? err.message : "Failed to extract PO",
        });
      }
    }

    const anySucceeded = results.some((r) => r.success);
    return NextResponse.json(
      { success: anySucceeded, results },
      { status: anySucceeded ? 200 : 400 }
    );
  } catch (error) {
    console.error("POST /api/po/extract error:", error);
    return NextResponse.json(
      { success: false, error: "PO extraction failed" },
      { status: 500 }
    );
  }
}
