import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { createCanvas } from "@napi-rs/canvas";
import * as XLSX from "xlsx";

const SAMPLES_DIR = path.join(process.cwd(), "public", "samples");
fs.mkdirSync(SAMPLES_DIR, { recursive: true });

// Minimal pure-Node ZIP writer to build valid OOXML .docx files readable by mammoth
function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, "utf-8");
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf-8");
    const crc = zlib.crc32(dataBuf) >>> 0;
    const compressed = zlib.deflateRawSync(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function escapeXml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function createDocxBuffer(lines) {
  const paragraphs = lines
    .map((line) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`)
    .join("");

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphs}</w:body>
</w:document>`;

  return createZipBuffer([
    { name: "[Content_Types].xml", content: contentTypes },
    { name: "_rels/.rels", content: rels },
    { name: "word/document.xml", content: documentXml },
  ]);
}

async function createPdfBuffer(title, lines) {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([595, 842]);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  let y = 780;
  page.drawText(title, { x: 50, y, size: 18, font: fontBold, color: rgb(0.08, 0.14, 0.25) });
  y -= 28;

  for (const line of lines) {
    page.drawText(line, { x: 50, y, size: 11, font: fontRegular, color: rgb(0.1, 0.15, 0.22) });
    y -= 18;
  }

  return Buffer.from(await pdfDoc.save());
}

function createScannedImageBuffer(title, lines) {
  const canvas = createCanvas(1200, 1400);
  const ctx = canvas.getContext("2d");

  // Slight off-white paper look with high-contrast dark text for reliable Tesseract OCR
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 3;
  ctx.strokeRect(40, 40, 1120, 1320);

  ctx.fillStyle = "#0f172a";
  ctx.font = "bold 36px Arial";
  ctx.fillText(title, 80, 115);

  ctx.font = "24px Arial";
  let y = 185;
  for (const line of lines) {
    ctx.fillText(line, 80, y);
    y += 44;
  }

  return canvas.toBuffer("image/png");
}

async function main() {
  // 1. Sample PO PDF (Edge Case 1 base PO: INR 100,000)
  const poPdf = await createPdfBuffer("PURCHASE ORDER (SYNTHETIC SAMPLE)", [
    "Buyer: Acme Procurement India Pvt Ltd",
    "PO Number: PO-2026-101",
    "PO Date: 2026-11-01",
    "Vendor ID: VND-101",
    "Vendor Name: Apex Industrial Supplies Pvt Ltd",
    "Currency: INR",
    "------------------------------------------------------------",
    "Item ID    Description                      Qty   Unit Price   Total",
    "IND-501    Hydraulic Valve Assembly          10   10000.00     100000.00",
    "------------------------------------------------------------",
    "Subtotal: INR 100000.00",
    "Tax: INR 0.00",
    "Total Amount: INR 100000.00",
  ]);
  fs.writeFileSync(path.join(SAMPLES_DIR, "PO-2026-101_Apex_Industrial.pdf"), poPdf);

  // 2. Sample Invoice 1A PDF (INR 40,000 - Approved)
  const inv1a = await createPdfBuffer("VENDOR TAX INVOICE (SYNTHETIC SAMPLE)", [
    "Invoice Number: INV-101-A",
    "Invoice Date: 2026-11-05",
    "Due Date: 2026-12-05",
    "PO Reference: PO-2026-101",
    "Vendor ID: VND-101",
    "Vendor Name: Apex Industrial Supplies Pvt Ltd",
    "Currency: INR",
    "------------------------------------------------------------",
    "IND-501  Hydraulic Valve Assembly  | Qty: 4 | Unit Price: INR 10000.00 | Total: INR 40000.00",
    "------------------------------------------------------------",
    "Subtotal: INR 40000.00",
    "Tax: INR 0.00",
    "Total Amount: INR 40000.00",
  ]);
  fs.writeFileSync(path.join(SAMPLES_DIR, "INV-101-A_Partial_40k.pdf"), inv1a);

  // 3. Sample Invoice 1B DOCX (INR 35,000 - Approved)
  const inv1bDocx = createDocxBuffer([
    "VENDOR INVOICE (SYNTHETIC SAMPLE)",
    "Invoice Number: INV-101-B",
    "Invoice Date: 2026-11-12",
    "Due Date: 2026-12-12",
    "PO Reference: PO-2026-101",
    "Vendor ID: VND-101",
    "Vendor Name: Apex Industrial Supplies Pvt Ltd",
    "Currency: INR",
    "Line Items:",
    "Item ID: IND-501 | Name: Hydraulic Valve Assembly | Quantity: 3.5 | Unit Price: 10000 | Total: 35000",
    "Subtotal: 35000",
    "Tax: 0",
    "Total Amount: 35000",
  ]);
  fs.writeFileSync(path.join(SAMPLES_DIR, "INV-101-B_Partial_35k.docx"), inv1bDocx);

  // 4. Sample Invoice 1C PDF (INR 30,000 - Rejected Over-Invoicing)
  const inv1c = await createPdfBuffer("VENDOR TAX INVOICE (SYNTHETIC SAMPLE)", [
    "Invoice Number: INV-101-C",
    "Invoice Date: 2026-11-18",
    "Due Date: 2026-12-18",
    "PO Reference: PO-2026-101",
    "Vendor ID: VND-101",
    "Vendor Name: Apex Industrial Supplies Pvt Ltd",
    "Currency: INR",
    "------------------------------------------------------------",
    "IND-501  Hydraulic Valve Assembly  | Qty: 3 | Unit Price: INR 10000.00 | Total: INR 30000.00",
    "------------------------------------------------------------",
    "Subtotal: INR 30000.00",
    "Tax: INR 0.00",
    "Total Amount: INR 30000.00",
  ]);
  fs.writeFileSync(path.join(SAMPLES_DIR, "INV-101-C_OverInvoice_30k.pdf"), inv1c);

  // 5. Edge Case 2: Missing PO Reference PDF
  const inv202 = await createPdfBuffer("VENDOR INVOICE (SYNTHETIC SAMPLE)", [
    "Invoice Number: INV-202",
    "Invoice Date: 2026-11-19",
    "Due Date: 2026-12-19",
    "Vendor ID: VND-201",
    "Vendor Name: Metro Office Tech Solutions",
    "Currency: INR",
    "Note: PO number not printed on invoice copy",
    "------------------------------------------------------------",
    "IT-100  Enterprise Wireless Access Point | Qty: 5 | Unit Price: INR 8000.00 | Total: INR 40000.00",
    "------------------------------------------------------------",
    "Subtotal: INR 40000.00",
    "Tax: INR 0.00",
    "Total Amount: INR 40000.00",
  ]);
  fs.writeFileSync(path.join(SAMPLES_DIR, "INV-202_Missing_PO_Ref.pdf"), inv202);

  // 6. Edge Case 3: Scanned PNG Copy of INV-101-A (Duplicate + OCR)
  const scannedPng = createScannedImageBuffer("APEX INDUSTRIAL SUPPLIES PVT LTD - INVOICE", [
    "SYNTHETIC SCANNED DOCUMENT",
    "Invoice Number: INV-101-A",
    "Invoice Date: 2026-11-05",
    "Due Date: 2026-12-05",
    "Referenced PO: PO-2026-101",
    "Vendor ID: VND-101",
    "Vendor Name: Apex Industrial Supplies Pvt Ltd",
    "Currency: INR",
    "Item: Hydraulic Valve Assembly (IND-501)",
    "Quantity: 4",
    "Unit Price: INR 10000.00",
    "Subtotal: INR 40000.00",
    "Tax: INR 0.00",
    "Total Amount: INR 40000.00",
  ]);
  fs.writeFileSync(path.join(SAMPLES_DIR, "INV-101-A_Scanned_Duplicate.png"), scannedPng);

  // 7. Edge Case 4A: Within 2% Tolerance (10,100 vs 10,000)
  const inv301 = await createPdfBuffer("VENDOR INVOICE (SYNTHETIC SAMPLE)", [
    "Invoice Number: INV-301",
    "Invoice Date: 2026-11-20",
    "Due Date: 2026-12-20",
    "PO Reference: PO-2026-301",
    "Vendor ID: VND-301",
    "Vendor Name: Precision Packaging Co",
    "Currency: INR",
    "------------------------------------------------------------",
    "PKG-10  Corrugated Shipping Pallets | Qty: 1 | Unit Price: INR 10100.00 | Total: INR 10100.00",
    "------------------------------------------------------------",
    "Subtotal: INR 10100.00",
    "Tax: INR 0.00",
    "Total Amount: INR 10100.00",
  ]);
  fs.writeFileSync(path.join(SAMPLES_DIR, "INV-301_Tolerance_10100.pdf"), inv301);

  // 8. Edge Case 4B: Exceeds 2% Tolerance (11,000 vs 10,000)
  const inv302 = await createPdfBuffer("VENDOR INVOICE (SYNTHETIC SAMPLE)", [
    "Invoice Number: INV-302",
    "Invoice Date: 2026-11-21",
    "Due Date: 2026-12-21",
    "PO Reference: PO-2026-301",
    "Vendor ID: VND-301",
    "Vendor Name: Precision Packaging Co",
    "Currency: INR",
    "------------------------------------------------------------",
    "PKG-10  Corrugated Shipping Pallets | Qty: 1 | Unit Price: INR 11000.00 | Total: INR 11000.00",
    "------------------------------------------------------------",
    "Subtotal: INR 11000.00",
    "Tax: INR 0.00",
    "Total Amount: INR 11000.00",
  ]);
  fs.writeFileSync(path.join(SAMPLES_DIR, "INV-302_Discrepancy_11000.pdf"), inv302);

  // 9. CSV and XLSX procurement batch records
  const rows = [
    {
      poNumber: "PO-2026-401",
      vendorId: "VND-101",
      vendorName: "Apex Industrial Supplies Pvt Ltd",
      poDate: "2026-11-10",
      currency: "INR",
      itemId: "IND-601",
      itemName: "Stainless Steel Flange Kit",
      quantity: 20,
      unitPrice: 1500,
      lineTotal: 30000,
      subtotal: 30000,
      totalTax: 5400,
      totalAmount: 35400,
    },
    {
      poNumber: "PO-2026-402",
      vendorId: "VND-201",
      vendorName: "Metro Office Tech Solutions",
      poDate: "2026-11-11",
      currency: "INR",
      itemId: "IT-200",
      itemName: "24-Port Managed Network Switch",
      quantity: 2,
      unitPrice: 25000,
      lineTotal: 50000,
      subtotal: 50000,
      totalTax: 0,
      totalAmount: 50000,
    },
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, "PurchaseOrders");
  XLSX.writeFile(wb, path.join(SAMPLES_DIR, "PO_Procurement_Batch.xlsx"));
  const csvContent = XLSX.utils.sheet_to_csv(ws);
  fs.writeFileSync(path.join(SAMPLES_DIR, "PO_Procurement_Batch.csv"), csvContent, "utf-8");

  // 10. Synthetic Handwritten-style Invoice PNG (cursive / angled strokes)
  {
    const canvas = createCanvas(1100, 1200);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fdfcf7";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 2;
    ctx.strokeRect(35, 35, 1030, 1130);

    ctx.fillStyle = "#1e293b";
    ctx.font = "italic 34px Georgia";
    ctx.fillText("HANDWRITTEN INVOICE (SYNTHETIC)", 70, 100);

    ctx.font = "italic 26px Georgia";
    const hwLines = [
      "Invoice No: INV-401-HW",
      "Date: 2026-11-24",
      "Vendor: Precision Packaging Co",
      "PO Ref: PO-2026-301",
      "Currency: INR",
      "Item: Corrugated Shipping Pallets (PKG-10)",
      "Qty: 2  x  10000  =  20000",
      "Tax: 0",
      "Total Amount: INR 20000",
    ];
    let y = 175;
    for (const line of hwLines) {
      ctx.save();
      ctx.translate(80, y);
      ctx.rotate(-0.015);
      ctx.fillText(line, 0, 0);
      ctx.restore();
      y += 65;
    }
    fs.writeFileSync(
      path.join(SAMPLES_DIR, "INV-401_Handwritten_Sample.png"),
      canvas.toBuffer("image/png")
    );
  }

  // 11. Synthetic Blurry & Low-Contrast Invoice PNG (using sharp blur + modulate)
  {
    const sharp = (await import("sharp")).default;
    const rawBuf = createScannedImageBuffer("PRECISION PACKAGING CO - INVOICE", [
      "SYNTHETIC BLURRY & LOW CONTRAST SAMPLE",
      "Invoice Number: INV-402-BLUR",
      "Invoice Date: 2026-11-25",
      "Referenced PO: PO-2026-301",
      "Vendor Name: Precision Packaging Co",
      "Currency: INR",
      "Item: Corrugated Shipping Pallets | Qty: 1 | Unit Price: 10000",
      "Total Amount: INR 10000.00",
    ]);
    const blurryBuf = await sharp(rawBuf)
      .blur(2.2)
      .modulate({ brightness: 1.05, saturation: 0.4 })
      .linear(0.55, 80) // compress contrast
      .png()
      .toBuffer();
    fs.writeFileSync(path.join(SAMPLES_DIR, "INV-402_Blurry_LowContrast.png"), blurryBuf);
  }

  // 12. Synthetic Rotated Invoice PNG
  {
    const sharp = (await import("sharp")).default;
    const rawBuf = createScannedImageBuffer("APEX INDUSTRIAL SUPPLIES - INVOICE", [
      "SYNTHETIC ROTATED SAMPLE",
      "Invoice Number: INV-404-ROT",
      "PO Reference: PO-2026-101",
      "Vendor Name: Apex Industrial Supplies Pvt Ltd",
      "Currency: INR",
      "Item: Hydraulic Valve Assembly | Qty: 1 | Unit Price: 10000",
      "Total Amount: INR 10000.00",
    ]);
    const rotatedBuf = await sharp(rawBuf).rotate(90).png().toBuffer();
    fs.writeFileSync(path.join(SAMPLES_DIR, "INV-404_Rotated.png"), rotatedBuf);
  }

  // 13. Synthetic USD Cross-Currency Invoice PDF
  {
    const usdPdf = await createPdfBuffer("INTERNATIONAL VENDOR INVOICE (SYNTHETIC)", [
      "Invoice Number: INV-403-USD",
      "Invoice Date: 2026-11-25",
      "Due Date: 2026-12-25",
      "PO Reference: PO-2026-301",
      "Vendor ID: VND-301",
      "Vendor Name: Precision Packaging Co",
      "Currency: USD",
      "Item: PKG-10 Corrugated Shipping Pallets | Qty: 1 | Unit Price: USD 110.00",
      "Subtotal: USD 110.00",
      "Tax: USD 0.00",
      "Total Amount: USD 110.00",
    ]);
    fs.writeFileSync(path.join(SAMPLES_DIR, "INV-403_USD_CrossCurrency.pdf"), usdPdf);
  }

  console.log("Generated synthetic sample files in public/samples/");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
