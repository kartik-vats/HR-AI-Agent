import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { createCanvas } from "@napi-rs/canvas";
import { runOcrOnImageBuffers } from "./ocr";
import { sha256Buffer } from "./normalize";
import { ExtractedPOData } from "../types/domain";
import { normalizeCurrency } from "./money";

export interface DocumentExtractionOutput {
  text: string;
  ocrApplied: boolean;
  ocrConfidence: number | null;
  documentHash: string;
  mimeType: string;
  extension: string;
  /** Populated when CSV/XLSX contains structured PO table rows */
  structuredPOsFromSpreadsheet?: ExtractedPOData[];
}

function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf(".");
  return idx >= 0 ? fileName.slice(idx + 1).toLowerCase() : "";
}

export function inferMimeType(fileName: string, providedMime?: string): string {
  if (providedMime && providedMime !== "application/octet-stream") {
    return providedMime;
  }
  const ext = getExtension(fileName);
  switch (ext) {
    case "pdf":
      return "application/pdf";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "csv":
      return "text/csv";
    case "xlsx":
    case "xls":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "txt":
      return "text/plain";
    default:
      return providedMime || "application/octet-stream";
  }
}

async function extractPdfTextAndMaybeOcr(buffer: Buffer): Promise<{
  text: string;
  ocrApplied: boolean;
  ocrConfidence: number | null;
}> {
  // Use pdfjs-dist legacy build for Node.js compatibility
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableWorker: true,
  } as Parameters<typeof pdfjs.getDocument>[0]);

  const pdfDoc = await loadingTask.promise;
  const pageTexts: string[] = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const content = await page.getTextContent();
    const strings = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .filter(Boolean);
    pageTexts.push(strings.join(" "));
  }

  const combinedText = pageTexts.join("\n").trim();
  const meaningfulChars = combinedText.replace(/[^a-zA-Z0-9]/g, "").length;

  // If machine-readable text exists, return without OCR
  if (meaningfulChars >= 40) {
    return {
      text: pageTexts.join("\n\n").trim(),
      ocrApplied: false,
      ocrConfidence: null,
    };
  }

  // Otherwise rasterize pages (up to 10 pages) and apply Tesseract OCR
  const pageBuffers: Buffer[] = [];
  const maxPages = Math.min(pdfDoc.numPages, 10);

  for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext("2d");

    // White background improves OCR accuracy on transparent PDFs
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
      canvas: canvas as unknown as HTMLCanvasElement,
    }).promise;

    pageBuffers.push(canvas.toBuffer("image/png"));
  }

  const ocr = await runOcrOnImageBuffers(pageBuffers);
  return {
    text: ocr.text || combinedText,
    ocrApplied: true,
    ocrConfidence: ocr.confidence,
  };
}

function tryParseProcurementSpreadsheet(buffer: Buffer): {
  text: string;
  structuredPOs?: ExtractedPOData[];
} {
  const workbook = XLSX.read(buffer, { type: "buffer" });
  const textParts: string[] = [];
  const allRows: Record<string, unknown>[] = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const csv = XLSX.utils.sheet_to_csv(sheet);
    textParts.push(`Sheet: ${sheetName}\n${csv}`);
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
    allRows.push(...rows);
  }

  const combinedText = textParts.join("\n\n").trim();
  if (allRows.length === 0) {
    return { text: combinedText };
  }

  // Attempt deterministic grouping by PO number if standard procurement columns exist
  const normalizeKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");
  const getVal = (row: Record<string, unknown>, candidates: string[]): unknown => {
    for (const [k, v] of Object.entries(row)) {
      const nk = normalizeKey(k);
      if (candidates.includes(nk) && v !== null && v !== undefined && String(v).trim() !== "") {
        return v;
      }
    }
    return null;
  };

  const toNum = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    const cleaned = String(v).replace(/[^0-9.-]/g, "");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  };

  const poGroups = new Map<string, Record<string, unknown>[]>();
  for (const row of allRows) {
    const poNum = getVal(row, ["ponumber", "purchaseordernumber", "po", "poid", "ordernumber"]);
    if (!poNum) continue;
    const key = String(poNum).trim();
    const arr = poGroups.get(key) || [];
    arr.push(row);
    poGroups.set(key, arr);
  }

  if (poGroups.size === 0) {
    return { text: combinedText };
  }

  const structuredPOs: ExtractedPOData[] = [];
  for (const [poNumber, rows] of poGroups.entries()) {
    const first = rows[0];
    const vendorName = getVal(first, ["vendorname", "vendor", "supplier", "suppliername"]);
    const vendorId = getVal(first, ["vendorid", "supplierid", "vendorcode"]);
    const vendorGSTIN = getVal(first, ["vendorgstin", "gstin", "taxid"]);
    const poDateRaw = getVal(first, ["podate", "date", "orderdate"]);
    const currencyRaw = getVal(first, ["currency", "curr"]);
    const currency = currencyRaw ? normalizeCurrency(String(currencyRaw)) : "INR";

    const items = rows.map((r) => {
      const itemName =
        getVal(r, ["itemname", "item", "description", "itemdescription", "product", "name"]) ||
        "Line Item";
      const itemId = getVal(r, ["itemid", "sku", "productid", "itemcode"]);
      const qty = toNum(getVal(r, ["quantity", "orderedquantity", "qty"])) ?? 1;
      const unitPrice = toNum(getVal(r, ["unitprice", "price", "rate"])) ?? 0;
      const lineTotal =
        toNum(getVal(r, ["linetotal", "totalprice", "itemtotal", "amount"])) ??
        Number((qty * unitPrice).toFixed(2));
      const taxAmt = toNum(getVal(r, ["itemtax", "taxamount", "tax"])) ?? null;
      return {
        itemId: itemId ? String(itemId).trim() : null,
        name: String(itemName).trim(),
        description: null,
        hsnCode: null,
        unit: getVal(r, ["unit", "uom"]) ? String(getVal(r, ["unit", "uom"])) : null,
        orderedQuantity: qty,
        unitPrice,
        taxRate: null,
        taxAmount: taxAmt,
        subtotal: Number((qty * unitPrice).toFixed(2)),
        totalPrice: lineTotal,
      };
    });

    const explicitSubtotal = toNum(getVal(first, ["subtotal", "netamount"]));
    const explicitTax = toNum(getVal(first, ["totaltax", "taxamount", "tax", "gst"]));
    const explicitTotal = toNum(getVal(first, ["totalamount", "pototal", "grandtotal", "total"]));

    const computedSub = Number(
      items.reduce((s, it) => s + (it.subtotal ?? 0), 0).toFixed(2)
    );
    const subtotal = explicitSubtotal ?? computedSub;
    const taxAmount = explicitTax ?? 0;
    const totalAmount = explicitTotal ?? Number((subtotal + taxAmount).toFixed(2));

    let poDate: string | null = null;
    if (poDateRaw) {
      const d = new Date(String(poDateRaw));
      if (!Number.isNaN(d.getTime())) poDate = d.toISOString().slice(0, 10);
    }

    structuredPOs.push({
      documentType: "purchase_order",
      poNumber,
      vendorId: vendorId ? String(vendorId).trim() : null,
      vendorName: vendorName ? String(vendorName).trim() : null,
      vendorGSTIN: vendorGSTIN ? String(vendorGSTIN).trim() : null,
      poDate,
      deliveryDate: null,
      currency,
      items,
      subtotal,
      taxAmount,
      totalAmount,
    });
  }

  return { text: combinedText, structuredPOs };
}

export async function extractDocumentContent(
  buffer: Buffer,
  fileName: string,
  providedMimeType?: string
): Promise<DocumentExtractionOutput> {
  const extension = getExtension(fileName);
  const mimeType = inferMimeType(fileName, providedMimeType);
  const documentHash = sha256Buffer(buffer);

  if (extension === "docx" || mimeType.includes("wordprocessingml")) {
    const result = await mammoth.extractRawText({ buffer });
    return {
      text: result.value.trim(),
      ocrApplied: false,
      ocrConfidence: null,
      documentHash,
      mimeType,
      extension,
    };
  }

  if (extension === "pdf" || mimeType === "application/pdf") {
    const pdfRes = await extractPdfTextAndMaybeOcr(buffer);
    return {
      text: pdfRes.text,
      ocrApplied: pdfRes.ocrApplied,
      ocrConfidence: pdfRes.ocrConfidence,
      documentHash,
      mimeType,
      extension,
    };
  }

  if (
    extension === "png" ||
    extension === "jpg" ||
    extension === "jpeg" ||
    mimeType.startsWith("image/")
  ) {
    const ocr = await runOcrOnImageBuffers([buffer]);
    return {
      text: ocr.text,
      ocrApplied: true,
      ocrConfidence: ocr.confidence,
      documentHash,
      mimeType,
      extension,
    };
  }

  if (
    extension === "csv" ||
    extension === "xlsx" ||
    extension === "xls" ||
    mimeType.includes("spreadsheetml") ||
    mimeType === "text/csv"
  ) {
    const parsed = tryParseProcurementSpreadsheet(buffer);
    return {
      text: parsed.text,
      ocrApplied: false,
      ocrConfidence: null,
      documentHash,
      mimeType,
      extension,
      structuredPOsFromSpreadsheet: parsed.structuredPOs,
    };
  }

  if (extension === "txt" || mimeType === "text/plain") {
    return {
      text: buffer.toString("utf-8").trim(),
      ocrApplied: false,
      ocrConfidence: null,
      documentHash,
      mimeType,
      extension,
    };
  }

  throw new Error(
    `Unsupported file format ".${extension || mimeType}". Supported formats: PDF, DOCX, PNG, JPG, JPEG, CSV, XLSX.`
  );
}
