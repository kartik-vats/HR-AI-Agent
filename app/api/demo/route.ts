import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import connectDB from "../../lib/db";
import Invoice from "../../models/Invoice";
import PurchaseOrder from "../../models/PurchaseOrder";
import Settings from "../../models/Settings";
import Vendor from "../../models/Vendor";
import { evaluateAndSaveInvoice } from "../../lib/processor";
import { normalizeText, sha256String } from "../../lib/normalize";
import { fromMinor, toMinor } from "../../lib/money";
import { ExtractedInvoiceData, ProcessingTimelineStep } from "../../types/domain";

export const runtime = "nodejs";

function readSampleFile(fileName: string): { buffer: Buffer | null; mimeType: string } {
  try {
    const filePath = path.join(process.cwd(), "public", "samples", fileName);
    if (!fs.existsSync(filePath)) return { buffer: null, mimeType: "application/octet-stream" };
    const buffer = fs.readFileSync(filePath);
    const ext = path.extname(fileName).toLowerCase();
    const mimeType =
      ext === ".pdf"
        ? "application/pdf"
        : ext === ".png"
          ? "image/png"
          : ext === ".docx"
            ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            : "application/octet-stream";
    return { buffer, mimeType };
  } catch {
    return { buffer: null, mimeType: "application/octet-stream" };
  }
}

function buildDemoTimeline(fileName: string, ocrApplied: boolean, ocrConfidence: number | null): ProcessingTimelineStep[] {
  const now = new Date().toISOString();
  return [
    {
      step: 1,
      name: "Document uploaded",
      status: "completed",
      timestamp: now,
      detail: `Loaded synthetic demo document "${fileName}".`,
    },
    {
      step: 2,
      name: "Text extraction completed",
      status: "completed",
      timestamp: now,
      detail: `Extracted text content from "${fileName}".`,
    },
    {
      step: 3,
      name: "OCR applied, if necessary",
      status: ocrApplied ? "completed" : "skipped",
      timestamp: now,
      detail: ocrApplied
        ? `Tesseract OCR applied on scanned copy (confidence: ${ocrConfidence ?? 92}%).`
        : "Machine-readable document; OCR not required.",
    },
    {
      step: 4,
      name: "AI extraction completed",
      status: "completed",
      timestamp: now,
      detail: "Structured invoice JSON loaded and schema-checked.",
    },
  ];
}

export async function POST() {
  try {
    await connectDB();

    // Clear existing synthetic demo records cleanly so demo reset is idempotent
    await Promise.all([
      Invoice.deleteMany({ isSyntheticDemo: true }),
      PurchaseOrder.deleteMany({ isSyntheticDemo: true }),
      Vendor.deleteMany({ isSyntheticDemo: true }),
    ]);

    // Ensure default 2% tolerance setting
    await Settings.findOneAndUpdate(
      { key: "default" },
      { $setOnInsert: { key: "default", amountTolerancePercent: 2 } },
      { upsert: true }
    );

    // 1. Seed Synthetic Vendors (including an explicitly UNAPPROVED vendor)
    const demoVendors = [
      {
        vendorId: "VND-101",
        vendorName: "Apex Industrial Supplies Pvt Ltd",
        normalizedName: normalizeText("Apex Industrial Supplies Pvt Ltd"),
        email: "billing@apexindustrial.example",
        gstin: "27AABCA1234F1Z5",
        approved: true,
        isSyntheticDemo: true,
      },
      {
        vendorId: "VND-201",
        vendorName: "Metro Office Tech Solutions",
        normalizedName: normalizeText("Metro Office Tech Solutions"),
        email: "accounts@metroofficetech.example",
        gstin: "29AABCM5678H1Z9",
        approved: true,
        isSyntheticDemo: true,
      },
      {
        vendorId: "VND-301",
        vendorName: "Precision Packaging Co",
        normalizedName: normalizeText("Precision Packaging Co"),
        email: "ar@precisionpack.example",
        gstin: "27AABCP9012K1Z2",
        approved: true,
        isSyntheticDemo: true,
      },
      {
        vendorId: "VND-999",
        vendorName: "Unverified Logistics LLC",
        normalizedName: normalizeText("Unverified Logistics LLC"),
        email: "info@unverifiedlogistics.example",
        gstin: null,
        approved: false,
        isSyntheticDemo: true,
      },
    ];

    for (const v of demoVendors) {
      await Vendor.findOneAndUpdate(
        { vendorId: v.vendorId },
        { $set: v },
        { upsert: true }
      );
    }

    // 2. Seed Synthetic Purchase Orders covering all 4 Edge Cases
    const poSpecs = [
      {
        poNumber: "PO-2026-101",
        vendorId: "VND-101",
        vendorName: "Apex Industrial Supplies Pvt Ltd",
        vendorGSTIN: "27AABCA1234F1Z5",
        poDate: new Date("2026-11-01"),
        currency: "INR",
        items: [
          {
            itemId: "IND-501",
            name: "Hydraulic Valve Assembly",
            orderedQuantity: 10,
            invoicedQuantity: 0,
            unitPrice: 10000,
            subtotal: 100000,
            totalPrice: 100000,
            unitPriceMinor: toMinor(10000, "INR"),
            totalPriceMinor: toMinor(100000, "INR"),
          },
        ],
        subtotal: 100000,
        taxAmount: 0,
        totalAmount: 100000,
      },
      // Edge Case 2: Two open POs from Metro Office Tech for same item -> ambiguous when PO# missing
      {
        poNumber: "PO-2026-201",
        vendorId: "VND-201",
        vendorName: "Metro Office Tech Solutions",
        vendorGSTIN: "29AABCM5678H1Z9",
        poDate: new Date("2026-11-03"),
        currency: "INR",
        items: [
          {
            itemId: "IT-100",
            name: "Enterprise Wireless Access Point",
            orderedQuantity: 5,
            invoicedQuantity: 0,
            unitPrice: 8000,
            subtotal: 40000,
            totalPrice: 40000,
            unitPriceMinor: toMinor(8000, "INR"),
            totalPriceMinor: toMinor(40000, "INR"),
          },
        ],
        subtotal: 40000,
        taxAmount: 0,
        totalAmount: 40000,
      },
      {
        poNumber: "PO-2026-202",
        vendorId: "VND-201",
        vendorName: "Metro Office Tech Solutions",
        vendorGSTIN: "29AABCM5678H1Z9",
        poDate: new Date("2026-11-08"),
        currency: "INR",
        items: [
          {
            itemId: "IT-100",
            name: "Enterprise Wireless Access Point",
            orderedQuantity: 5,
            invoicedQuantity: 0,
            unitPrice: 8000,
            subtotal: 40000,
            totalPrice: 40000,
            unitPriceMinor: toMinor(8000, "INR"),
            totalPriceMinor: toMinor(40000, "INR"),
          },
        ],
        subtotal: 40000,
        taxAmount: 0,
        totalAmount: 40000,
      },
      // Edge Case 4: PO with sufficient balance (50,000) for independent 10,100 vs 11,000 tests
      {
        poNumber: "PO-2026-301",
        vendorId: "VND-301",
        vendorName: "Precision Packaging Co",
        vendorGSTIN: "27AABCP9012K1Z2",
        poDate: new Date("2026-11-04"),
        currency: "INR",
        items: [
          {
            itemId: "PKG-10",
            name: "Corrugated Shipping Pallets",
            orderedQuantity: 5,
            invoicedQuantity: 0,
            unitPrice: 10000,
            subtotal: 50000,
            totalPrice: 50000,
            unitPriceMinor: toMinor(10000, "INR"),
            totalPriceMinor: toMinor(50000, "INR"),
          },
        ],
        subtotal: 50000,
        taxAmount: 0,
        totalAmount: 50000,
      },
    ];

    for (const poSpec of poSpecs) {
      const totalMinor = toMinor(poSpec.totalAmount, poSpec.currency);
      await PurchaseOrder.findOneAndUpdate(
        { poNumber: poSpec.poNumber },
        {
          $set: {
            ...poSpec,
            vendorNormalizedName: normalizeText(poSpec.vendorName),
            invoicedAmount: 0,
            remainingAmount: fromMinor(totalMinor, poSpec.currency),
            subtotalMinor: toMinor(poSpec.subtotal, poSpec.currency),
            taxMinor: toMinor(poSpec.taxAmount, poSpec.currency),
            totalMinor,
            invoicedMinor: 0,
            remainingMinor: totalMinor,
            status: "Open",
            isSyntheticDemo: true,
          },
        },
        { upsert: true }
      );
    }

    // 3. Process Demo Invoices sequentially through the REAL deterministic engine
    const demoInvoices: Array<{
      fileName: string;
      ocrApplied: boolean;
      ocrConfidence: number | null;
      extractedText: string;
      extracted: ExtractedInvoiceData;
    }> = [
      // Edge Case 1A: ₹40,000 against ₹100,000 PO -> APPROVED
      {
        fileName: "INV-101-A_Partial_40k.pdf",
        ocrApplied: false,
        ocrConfidence: null,
        extractedText:
          "SYNTHETIC SAMPLE\nInvoice Number: INV-101-A\nPO Reference: PO-2026-101\nVendor: Apex Industrial Supplies Pvt Ltd (VND-101)\nItem: Hydraulic Valve Assembly (IND-501) Qty: 4 Unit Price: 10000 Total: INR 40000",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-101-A",
          poNumber: "PO-2026-101",
          vendorId: "VND-101",
          vendorName: "Apex Industrial Supplies Pvt Ltd",
          vendorGSTIN: "27AABCA1234F1Z5",
          invoiceDate: "2026-11-05",
          dueDate: "2026-12-05",
          currency: "INR",
          items: [
            {
              itemId: "IND-501",
              name: "Hydraulic Valve Assembly",
              quantity: 4,
              unitPrice: 10000,
              subtotal: 40000,
              totalPrice: 40000,
            },
          ],
          subtotal: 40000,
          taxAmount: 0,
          totalAmount: 40000,
          extractionMeta: {
            explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items", "totalAmount"],
            calculatedOrInferred: [],
            bundledItemsDetected: false,
            taxHandling: "none",
            confidenceNotes: ["Synthetic Edge Case 1A: First partial invoice ₹40,000"],
          },
        },
      },
      // Edge Case 1B: ₹35,000 against ₹100,000 PO -> APPROVED (Remaining ₹25,000)
      {
        fileName: "INV-101-B_Partial_35k.docx",
        ocrApplied: false,
        ocrConfidence: null,
        extractedText:
          "SYNTHETIC SAMPLE\nInvoice Number: INV-101-B\nPO Reference: PO-2026-101\nVendor: Apex Industrial Supplies Pvt Ltd (VND-101)\nItem: Hydraulic Valve Assembly (IND-501) Qty: 3.5 Unit Price: 10000 Total: INR 35000",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-101-B",
          poNumber: "PO-2026-101",
          vendorId: "VND-101",
          vendorName: "Apex Industrial Supplies Pvt Ltd",
          vendorGSTIN: "27AABCA1234F1Z5",
          invoiceDate: "2026-11-12",
          dueDate: "2026-12-12",
          currency: "INR",
          items: [
            {
              itemId: "IND-501",
              name: "Hydraulic Valve Assembly",
              quantity: 3.5,
              unitPrice: 10000,
              subtotal: 35000,
              totalPrice: 35000,
            },
          ],
          subtotal: 35000,
          taxAmount: 0,
          totalAmount: 35000,
          extractionMeta: {
            explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items", "totalAmount"],
            calculatedOrInferred: [],
            bundledItemsDetected: false,
            taxHandling: "none",
            confidenceNotes: ["Synthetic Edge Case 1B: Second partial invoice ₹35,000"],
          },
        },
      },
      // Edge Case 1C: ₹30,000 against ₹25,000 remaining -> REJECTED
      {
        fileName: "INV-101-C_OverInvoice_30k.pdf",
        ocrApplied: false,
        ocrConfidence: null,
        extractedText:
          "SYNTHETIC SAMPLE\nInvoice Number: INV-101-C\nPO Reference: PO-2026-101\nVendor: Apex Industrial Supplies Pvt Ltd (VND-101)\nItem: Hydraulic Valve Assembly (IND-501) Qty: 3 Unit Price: 10000 Total: INR 30000",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-101-C",
          poNumber: "PO-2026-101",
          vendorId: "VND-101",
          vendorName: "Apex Industrial Supplies Pvt Ltd",
          vendorGSTIN: "27AABCA1234F1Z5",
          invoiceDate: "2026-11-18",
          dueDate: "2026-12-18",
          currency: "INR",
          items: [
            {
              itemId: "IND-501",
              name: "Hydraulic Valve Assembly",
              quantity: 3,
              unitPrice: 10000,
              subtotal: 30000,
              totalPrice: 30000,
            },
          ],
          subtotal: 30000,
          taxAmount: 0,
          totalAmount: 30000,
          extractionMeta: {
            explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items", "totalAmount"],
            calculatedOrInferred: [],
            bundledItemsDetected: false,
            taxHandling: "none",
            confidenceNotes: ["Synthetic Edge Case 1C: Cumulative over-invoicing ₹30,000 vs ₹25,000 remaining"],
          },
        },
      },
      // Edge Case 2: Missing PO Reference -> NEEDS_REVIEW with candidate POs
      {
        fileName: "INV-202_Missing_PO_Ref.pdf",
        ocrApplied: false,
        ocrConfidence: null,
        extractedText:
          "SYNTHETIC SAMPLE\nInvoice Number: INV-202\nPO Reference: (Missing)\nVendor: Metro Office Tech Solutions (VND-201)\nItem: Enterprise Wireless Access Point (IT-100) Qty: 5 Unit Price: 8000 Total: INR 40000",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-202",
          poNumber: null,
          vendorId: "VND-201",
          vendorName: "Metro Office Tech Solutions",
          vendorGSTIN: "29AABCM5678H1Z9",
          invoiceDate: "2026-11-19",
          dueDate: "2026-12-19",
          currency: "INR",
          items: [
            {
              itemId: "IT-100",
              name: "Enterprise Wireless Access Point",
              quantity: 5,
              unitPrice: 8000,
              subtotal: 40000,
              totalPrice: 40000,
            },
          ],
          subtotal: 40000,
          taxAmount: 0,
          totalAmount: 40000,
          extractionMeta: {
            explicitlyExtracted: ["invoiceNumber", "vendorName", "items", "totalAmount"],
            calculatedOrInferred: [],
            bundledItemsDetected: false,
            taxHandling: "none",
            confidenceNotes: ["Synthetic Edge Case 2: Missing PO number with multiple candidate POs"],
          },
        },
      },
      // Edge Case 3: Duplicate Invoice via Scanned Copy (different filename + OCR) -> REJECTED
      {
        fileName: "INV-101-A_Scanned_Duplicate.png",
        ocrApplied: true,
        ocrConfidence: 94.5,
        extractedText:
          "APEX INDUSTRIAL SUPPLIES PVT LTD - INVOICE\nSYNTHETIC SCANNED DOCUMENT\nInvoice Number: INV-101-A\nReferenced PO: PO-2026-101\nVendor ID: VND-101\nItem: Hydraulic Valve Assembly (IND-501)\nQuantity: 4\nUnit Price: INR 10000.00\nTotal Amount: INR 40000.00",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-101-A",
          poNumber: "PO-2026-101",
          vendorId: "VND-101",
          vendorName: "Apex Industrial Supplies Pvt Ltd",
          vendorGSTIN: "27AABCA1234F1Z5",
          invoiceDate: "2026-11-05",
          dueDate: "2026-12-05",
          currency: "INR",
          items: [
            {
              itemId: "IND-501",
              name: "Hydraulic Valve Assembly",
              quantity: 4,
              unitPrice: 10000,
              subtotal: 40000,
              totalPrice: 40000,
            },
          ],
          subtotal: 40000,
          taxAmount: 0,
          totalAmount: 40000,
          extractionMeta: {
            explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items", "totalAmount"],
            calculatedOrInferred: [],
            bundledItemsDetected: false,
            taxHandling: "none",
            confidenceNotes: ["Synthetic Edge Case 3: Scanned duplicate detected via extracted vendor + invoice number"],
          },
        },
      },
      // Edge Case 4A: Within 2% Tolerance (₹10,100 vs ₹10,000) -> APPROVED
      {
        fileName: "INV-301_Tolerance_10100.pdf",
        ocrApplied: false,
        ocrConfidence: null,
        extractedText:
          "SYNTHETIC SAMPLE\nInvoice Number: INV-301\nPO Reference: PO-2026-301\nVendor: Precision Packaging Co (VND-301)\nItem: Corrugated Shipping Pallets (PKG-10) Qty: 1 Unit Price: 10100 Total: INR 10100",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-301",
          poNumber: "PO-2026-301",
          vendorId: "VND-301",
          vendorName: "Precision Packaging Co",
          vendorGSTIN: "27AABCP9012K1Z2",
          invoiceDate: "2026-11-20",
          dueDate: "2026-12-20",
          currency: "INR",
          items: [
            {
              itemId: "PKG-10",
              name: "Corrugated Shipping Pallets",
              quantity: 1,
              unitPrice: 10100,
              subtotal: 10100,
              totalPrice: 10100,
            },
          ],
          subtotal: 10100,
          taxAmount: 0,
          totalAmount: 10100,
          extractionMeta: {
            explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items", "totalAmount"],
            calculatedOrInferred: [],
            bundledItemsDetected: false,
            taxHandling: "none",
            confidenceNotes: ["Synthetic Edge Case 4A: 1.00% variance within 2% tolerance"],
          },
        },
      },
      // Edge Case 4B: Exceeds 2% Tolerance (₹11,000 vs ₹10,000) -> NEEDS_REVIEW
      {
        fileName: "INV-302_Discrepancy_11000.pdf",
        ocrApplied: false,
        ocrConfidence: null,
        extractedText:
          "SYNTHETIC SAMPLE\nInvoice Number: INV-302\nPO Reference: PO-2026-301\nVendor: Precision Packaging Co (VND-301)\nItem: Corrugated Shipping Pallets (PKG-10) Qty: 1 Unit Price: 11000 Total: INR 11000",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-302",
          poNumber: "PO-2026-301",
          vendorId: "VND-301",
          vendorName: "Precision Packaging Co",
          vendorGSTIN: "27AABCP9012K1Z2",
          invoiceDate: "2026-11-21",
          dueDate: "2026-12-21",
          currency: "INR",
          items: [
            {
              itemId: "PKG-10",
              name: "Corrugated Shipping Pallets",
              quantity: 1,
              unitPrice: 11000,
              subtotal: 11000,
              totalPrice: 11000,
            },
          ],
          subtotal: 11000,
          taxAmount: 0,
          totalAmount: 11000,
          extractionMeta: {
            explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items", "totalAmount"],
            calculatedOrInferred: [],
            bundledItemsDetected: false,
            taxHandling: "none",
            confidenceNotes: ["Synthetic Edge Case 4B: 10.00% variance exceeds 2% tolerance"],
          },
        },
      },
    ];

    for (const demo of demoInvoices) {
      const { buffer, mimeType } = readSampleFile(demo.fileName);
      await evaluateAndSaveInvoice({
        existingInvoiceDoc: null,
        extracted: demo.extracted,
        rawExtractedJson: demo.extracted,
        extractedText: demo.extractedText,
        ocrApplied: demo.ocrApplied,
        ocrConfidence: demo.ocrConfidence,
        sourceFileName: demo.fileName,
        sourceMimeType: mimeType,
        sourceFileData: buffer ? buffer.toString("base64") : null,
        documentHash: sha256String(`synthetic:${demo.fileName}`),
        timelinePrefix: buildDemoTimeline(demo.fileName, demo.ocrApplied, demo.ocrConfidence),
        isSyntheticDemo: true,
      });
    }

    return NextResponse.json({
      success: true,
      message:
        "Loaded 4 synthetic vendors, 4 purchase orders, and 7 demo invoices demonstrating all 4 edge cases.",
    });
  } catch (error) {
    console.error("POST /api/demo error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to load demo data",
      },
      { status: 500 }
    );
  }
}

export async function DELETE() {
  try {
    await connectDB();
    await Promise.all([
      Invoice.deleteMany({ isSyntheticDemo: true }),
      PurchaseOrder.deleteMany({ isSyntheticDemo: true }),
      Vendor.deleteMany({ isSyntheticDemo: true }),
    ]);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/demo error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to clear demo data" },
      { status: 500 }
    );
  }
}
