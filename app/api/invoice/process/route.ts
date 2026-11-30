import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../../lib/db";
import Invoice from "../../../models/Invoice";
import PurchaseOrder from "../../../models/PurchaseOrder";
import {
  processNewInvoiceUpload,
  reprocessExistingInvoice,
} from "../../../lib/processor";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    await connectDB();

    const contentType = req.headers.get("content-type") || "";

    // JSON request: reprocess an existing invoice (optionally after assigning a manual PO)
    if (contentType.includes("application/json")) {
      const body = await req.json();
      const invoiceId = body.invoiceId;
      if (!invoiceId) {
        return NextResponse.json(
          { success: false, error: "invoiceId is required" },
          { status: 400 }
        );
      }

      if (body.assignPoNumber || body.assignPoId) {
        let poNum = body.assignPoNumber ? String(body.assignPoNumber).trim() : null;
        if (!poNum && body.assignPoId) {
          const po = await PurchaseOrder.findById(body.assignPoId).lean();
          if (po) poNum = po.poNumber;
        }
        if (poNum) {
          await Invoice.updateOne(
            { _id: invoiceId },
            {
              $set: {
                poNumber: poNum,
                "rawExtractedJson.poNumber": poNum,
              },
            }
          );
        }
      }

      const updated = await reprocessExistingInvoice(String(invoiceId));
      return NextResponse.json({
        success: true,
        invoice: updated,
      });
    }

    // Multipart upload: process one or multiple invoices simultaneously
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
          error: "Please upload at least one invoice file (PDF, DOCX, PNG, JPG, JPEG).",
        },
        { status: 400 }
      );
    }

    const results: Array<{
      fileName: string;
      success: boolean;
      invoice?: unknown;
      error?: string;
    }> = [];

    // Process sequentially so cumulative PO balances & duplicate checks within the same batch
    // see earlier invoices in the batch immediately and deterministically.
    for (const file of files) {
      try {
        const buffer = Buffer.from(await file.arrayBuffer());
        const savedInvoice = await processNewInvoiceUpload({
          fileBuffer: buffer,
          fileName: file.name,
          mimeType: file.type,
        });
        results.push({
          fileName: file.name,
          success: true,
          invoice: savedInvoice,
        });
      } catch (err) {
        console.error(`Failed processing invoice "${file.name}":`, err);
        results.push({
          fileName: file.name,
          success: false,
          error: err instanceof Error ? err.message : "Invoice processing failed",
        });
      }
    }

    const anySucceeded = results.some((r) => r.success);
    return NextResponse.json(
      {
        success: anySucceeded,
        totalFiles: files.length,
        processedCount: results.filter((r) => r.success).length,
        results,
      },
      { status: anySucceeded ? 200 : 422 }
    );
  } catch (error) {
    console.error("POST /api/invoice/process error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Invoice processing failed",
      },
      { status: 500 }
    );
  }
}
