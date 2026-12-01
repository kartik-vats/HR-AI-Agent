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
import {
  ExtractedInvoiceData,
  ExtractionEngine,
  ExtractionFieldUncertainty,
  ExtractionStatus,
  ProcessingTimelineStep,
} from "../../types/domain";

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

function buildDemoTimeline(
  fileName: string,
  engine: ExtractionEngine,
  ocrApplied: boolean,
  ocrConfidence: number | null
): ProcessingTimelineStep[] {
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
      name: "Document classification & preprocessing",
      status: "completed",
      timestamp: now,
      detail: `Classified "${fileName}" for ${engine} pipeline.`,
    },
    {
      step: 3,
      name: "Extraction engine & fallback routing",
      status: "completed",
      timestamp: now,
      detail: ocrApplied
        ? `Engine: ${engine} · Tesseract OCR confidence: ${ocrConfidence ?? 92}%`
        : `Engine: ${engine} · Machine/vision extraction completed`,
    },
  ];
}

export async function POST() {
  try {
    await connectDB();

    await Promise.all([
      Invoice.deleteMany({ isSyntheticDemo: true }),
      PurchaseOrder.deleteMany({ isSyntheticDemo: true }),
      Vendor.deleteMany({ isSyntheticDemo: true }),
    ]);

    await Settings.findOneAndUpdate(
      { key: "default" },
      {
        $setOnInsert: {
          key: "default",
          amountTolerancePercent: 2,
          ocrConfidenceThreshold: 80,
          requireVendorApproval: false,
          baseCurrency: "INR",
        },
      },
      { upsert: true }
    );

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
      await Vendor.findOneAndUpdate({ vendorId: v.vendorId }, { $set: v }, { upsert: true });
    }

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
            deliveredQuantity: 7,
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
        deliveryStatus: "Partially Fulfilled" as const,
      },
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
            deliveredQuantity: 5,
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
        deliveryStatus: "Completed" as const,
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
            deliveredQuantity: 0,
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
        deliveryStatus: "Pending" as const,
      },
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
            orderedQuantity: 8,
            deliveredQuantity: 8,
            invoicedQuantity: 0,
            unitPrice: 10000,
            subtotal: 80000,
            totalPrice: 80000,
            unitPriceMinor: toMinor(10000, "INR"),
            totalPriceMinor: toMinor(80000, "INR"),
          },
        ],
        subtotal: 80000,
        taxAmount: 0,
        totalAmount: 80000,
        deliveryStatus: "Completed" as const,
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
            originalCurrency: poSpec.currency,
            normalizedCurrency: "INR",
            normalizedTotalAmount: poSpec.totalAmount,
            exchangeRateUsed: 1,
            exchangeRateDate: "2026-11-01",
            exchangeRateProvider: "identity",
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

    const demoInvoices: Array<{
      fileName: string;
      engine: ExtractionEngine;
      aiProvider: string;
      aiModel: string;
      extractionStatus: ExtractionStatus;
      ocrApplied: boolean;
      ocrConfidence: number | null;
      uncertainFields: ExtractionFieldUncertainty[];
      reviewReasons: string[];
      extractedText: string;
      extracted: ExtractedInvoiceData;
      partialPayment?: { amount: number; date: string; ref: string };
    }> = [
      {
        fileName: "INV-101-A_Partial_40k.pdf",
        engine: "text_groq",
        aiProvider: "Groq",
        aiModel: "openai/gpt-oss-120b",
        extractionStatus: "Extracted Successfully",
        ocrApplied: false,
        ocrConfidence: null,
        uncertainFields: [],
        reviewReasons: [],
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
          dueDate: "2026-12-20",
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
            confidenceNotes: [],
          },
        },
        partialPayment: { amount: 15000, date: "2026-11-10", ref: "UTR-DEMO-001" },
      },
      {
        fileName: "INV-101-B_Partial_35k.docx",
        engine: "text_groq",
        aiProvider: "Groq",
        aiModel: "openai/gpt-oss-120b",
        extractionStatus: "Extracted Successfully",
        ocrApplied: false,
        ocrConfidence: null,
        uncertainFields: [],
        reviewReasons: [],
        extractedText:
          "SYNTHETIC SAMPLE\nInvoice Number: INV-101-B\nPO Reference: PO-2026-101\nVendor: Apex Industrial Supplies Pvt Ltd (VND-101)\nDue Date: 2026-11-15 (Overdue example)\nItem: Hydraulic Valve Assembly (IND-501) Qty: 3.5 Unit Price: 10000 Total: INR 35000",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-101-B",
          poNumber: "PO-2026-101",
          vendorId: "VND-101",
          vendorName: "Apex Industrial Supplies Pvt Ltd",
          vendorGSTIN: "27AABCA1234F1Z5",
          invoiceDate: "2026-11-02",
          dueDate: "2026-11-15",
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
            confidenceNotes: [],
          },
        },
      },
      {
        fileName: "INV-101-C_OverInvoice_30k.pdf",
        engine: "text_groq",
        aiProvider: "Groq",
        aiModel: "openai/gpt-oss-120b",
        extractionStatus: "Extracted Successfully",
        ocrApplied: false,
        ocrConfidence: null,
        uncertainFields: [],
        reviewReasons: [],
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
            confidenceNotes: [],
          },
        },
      },
      {
        fileName: "INV-202_Missing_PO_Ref.pdf",
        engine: "text_groq",
        aiProvider: "Groq",
        aiModel: "openai/gpt-oss-120b",
        extractionStatus: "Extracted Successfully",
        ocrApplied: false,
        ocrConfidence: null,
        uncertainFields: [],
        reviewReasons: [],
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
            confidenceNotes: [],
          },
        },
      },
      {
        fileName: "INV-101-A_Scanned_Duplicate.png",
        engine: "tesseract",
        aiProvider: "Tesseract.js + Groq",
        aiModel: "openai/gpt-oss-120b",
        extractionStatus: "Extracted Successfully",
        ocrApplied: true,
        ocrConfidence: 94.0,
        uncertainFields: [],
        reviewReasons: [],
        extractedText:
          "APEX INDUSTRIAL SUPPLIES PVT LTD - INVOICE\nInvoice Number: INV-101-A\nReferenced PO: PO-2026-101\nVendor ID: VND-101\nTotal Amount: INR 40000.00",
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
            confidenceNotes: [],
          },
        },
      },
      {
        fileName: "INV-301_Tolerance_10100.pdf",
        engine: "text_groq",
        aiProvider: "Groq",
        aiModel: "openai/gpt-oss-120b",
        extractionStatus: "Extracted Successfully",
        ocrApplied: false,
        ocrConfidence: null,
        uncertainFields: [],
        reviewReasons: [],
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
            confidenceNotes: [],
          },
        },
      },
      {
        fileName: "INV-302_Discrepancy_11000.pdf",
        engine: "text_groq",
        aiProvider: "Groq",
        aiModel: "openai/gpt-oss-120b",
        extractionStatus: "Extracted Successfully",
        ocrApplied: false,
        ocrConfidence: null,
        uncertainFields: [],
        reviewReasons: [],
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
            confidenceNotes: [],
          },
        },
      },
      // Handwritten multimodal example requiring human review
      {
        fileName: "INV-401_Handwritten_Sample.png",
        engine: "gemini",
        aiProvider: "Google Gemini",
        aiModel: "gemini-3.8-flash",
        extractionStatus: "Needs Review",
        ocrApplied: false,
        ocrConfidence: null,
        uncertainFields: [
          {
            field: "totalAmount",
            reason: "Handwritten digit in total amount requires human confirmation.",
            supportingText: "Total Amount: INR 20000",
          },
        ],
        reviewReasons: ["Extraction uncertainty flagged on handwritten totalAmount."],
        extractedText: "[Extracted via Gemini multimodal (synthetic handwritten demo)]",
        extracted: {
          documentType: "invoice",
          invoiceNumber: "INV-401-HW",
          poNumber: "PO-2026-301",
          vendorId: "VND-301",
          vendorName: "Precision Packaging Co",
          vendorGSTIN: "27AABCP9012K1Z2",
          invoiceDate: "2026-11-24",
          dueDate: "2026-12-24",
          currency: "INR",
          items: [
            {
              itemId: "PKG-10",
              name: "Corrugated Shipping Pallets",
              quantity: 2,
              unitPrice: 10000,
              subtotal: 20000,
              totalPrice: 20000,
              isHandwritten: true,
            },
          ],
          subtotal: 20000,
          taxAmount: 0,
          totalAmount: 20000,
          extractionMeta: {
            explicitlyExtracted: ["invoiceNumber", "poNumber", "vendorName", "items"],
            calculatedOrInferred: [],
            bundledItemsDetected: false,
            taxHandling: "none",
            confidenceNotes: ["Handwritten amounts detected"],
            uncertainFields: [
              {
                field: "totalAmount",
                reason: "Handwritten digit requires confirmation.",
              },
            ],
          },
        },
      },
    ];

    for (const demo of demoInvoices) {
      const { buffer, mimeType } = readSampleFile(demo.fileName);
      const saved = await evaluateAndSaveInvoice({
        existingInvoiceDoc: null,
        extracted: demo.extracted,
        rawExtractedJson: demo.extracted,
        extractedText: demo.extractedText,
        extractionStatus: demo.extractionStatus,
        extractionEngine: demo.engine,
        aiProvider: demo.aiProvider,
        aiModel: demo.aiModel,
        fallbackTriggered: false,
        fallbackReason: null,
        technicalFailures: [],
        imageQualityWarnings: [],
        preprocessingApplied: [],
        preprocessedImageData: null,
        uncertainFields: demo.uncertainFields,
        conflictingFields: [],
        ocrApplied: demo.ocrApplied,
        ocrConfidence: demo.ocrConfidence,
        ocrWordConfidences: [],
        pageExtractionSummary: ["Synthetic demo scenario"],
        processingDurationMs: 420,
        reviewReasons: demo.reviewReasons,
        sourceFileName: demo.fileName,
        sourceMimeType: mimeType,
        sourceFileData: buffer ? buffer.toString("base64") : null,
        documentHash: sha256String(`synthetic:${demo.fileName}`),
        timelinePrefix: buildDemoTimeline(
          demo.fileName,
          demo.engine,
          demo.ocrApplied,
          demo.ocrConfidence
        ),
        isSyntheticDemo: true,
      });

      if (demo.partialPayment && saved.decision === "APPROVED") {
        const payAmt = demo.partialPayment.amount;
        const payMinor = toMinor(payAmt, "INR");
        const totalMinor = saved.totalMinor || toMinor(saved.totalAmount ?? 0, "INR");
        const remMinor = Math.max(0, totalMinor - payMinor);
        saved.totalPaidAmount = payAmt;
        saved.totalPaidMinor = payMinor;
        saved.remainingPayableAmount = fromMinor(remMinor, "INR");
        saved.remainingPayableMinor = remMinor;
        saved.paymentStatus = remMinor <= 0 ? "Paid" : "Partially Paid";
        saved.paymentHistory = [
          {
            amount: payAmt,
            currency: "INR",
            exchangeRateUsed: 1,
            amountInBaseCurrency: payAmt,
            paymentDate: demo.partialPayment.date,
            reference: demo.partialPayment.ref,
            method: "NEFT",
            recordedAt: new Date().toISOString(),
          },
        ];
        await saved.save();
      }
    }

    return NextResponse.json({
      success: true,
      message:
        "Loaded 4 synthetic vendors, 4 purchase orders, and 8 demo invoices (split partial payments, overdue, over-invoicing, ambiguous PO, scanned duplicate, tolerance, and handwritten review).",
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
