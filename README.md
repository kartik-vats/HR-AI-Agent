# InvoiceVerify — AI-Powered Invoice Processing & Purchase Order Matching

InvoiceVerify is a Next.js + TypeScript + MongoDB application that extracts vendor invoice and purchase order data from PDFs (machine-readable and scanned), DOCX files, images, and spreadsheets, matches invoices against Purchase Orders, runs deterministic financial validation rules, and produces explainable approval decisions with a complete 10-step audit trail.

## 1. Setup Instructions

### Prerequisites
- Node.js 20+ (tested on Node v24.17.0)
- MongoDB instance (local or Atlas)
- A Groq API key

### Environment Variables
Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Fill in the two required variables:

```env
GROQ_API_KEY=your_groq_api_key
MONGODB_URI=mongodb://localhost:27017/invoice_verify
```

All API keys remain strictly server-side inside Next.js Route Handlers.

### Install & Run

```bash
npm install
npm run generate:samples   # optional: regenerates synthetic samples in public/samples/
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

To explore immediately, click **Load Synthetic Demo Data** on the Dashboard to load 4 synthetic vendors, 4 Purchase Orders, and 7 demo invoices demonstrating all four edge cases.

### Verification Commands

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

---

## 2. Architecture Overview

- **Frontend (`app/`)**:
  - `/` — Dashboard (KPIs: total/approved/rejected/needs-review counts, approved value, recent activity, synthetic demo loader, downloadable sample documents)
  - `/po` & `/po/[id]` — Purchase Order Management (multi-file upload for PDF, DOCX, PNG/JPG/JPEG, CSV, XLSX; manual add/edit/delete; remaining balance & linked invoices)
  - `/invoice` & `/invoice/[id]` — Invoice Processing & Explainable Decision View (multi-invoice upload, inline document preview, side-by-side PO comparison, validation table, 10-step timeline, raw text & JSON inspector, manual PO assignment & reprocessing)
  - `/vendors` — Vendor Approval Directory (explicitly approve/unapprove vendors; never auto-approved from uploaded documents)
  - `/settings` — Validation Rules Configuration (configurable price/amount tolerance percentage, default `2%`)

- **Backend API Routes (`app/api/`)**:
  - `/api/po`, `/api/po/[id]`, `/api/po/extract`
  - `/api/invoice`, `/api/invoice/[id]`, `/api/invoice/[id]/file`, `/api/invoice/extract`, `/api/invoice/process`
  - `/api/vendors`, `/api/settings`, `/api/dashboard`, `/api/demo`, `/api/test-db`

- **Core Utilities (`app/lib/`)**:
  - `db.ts` — Cached Mongoose connection
  - `documentExtractor.ts` & `ocr.ts` — Text extraction for DOCX (`mammoth`), machine-readable PDF (`pdfjs-dist`), scanned PDF & images (`@napi-rs/canvas` + `tesseract.js`), and CSV/XLSX (`xlsx`)
  - `groq.ts` — Structured JSON extraction via Groq (`openai/gpt-oss-120b`) with prompt-injection boundaries, `null` preservation for missing fields, and explicit vs calculated metadata
  - `money.ts` — Integer minor-currency-unit arithmetic (e.g., paise/cents) and exact basis-point tolerance checks
  - `matching.ts` — Exact PO matching + fallback vendor/line-item/price/remaining-balance matching with ambiguity flagging
  - `validation.ts` — 12 deterministic TypeScript validation rules
  - `decision.ts` — Explainable `APPROVED`, `NEEDS_REVIEW`, or `REJECTED` decision generator
  - `processor.ts` — End-to-end 10-step pipeline with atomic conditional PO balance updates and idempotent reprocessing

- **Mongoose Models (`app/models/`)**:
  - `PurchaseOrder`, `Invoice`, `Vendor`, `Settings`

---

## 3. Deterministic Validation Rules

Groq is used strictly for document understanding and structured extraction. Every financial calculation and decision is deterministic TypeScript:

1. **Vendor Approval Check**: Rejects unregistered or unapproved vendors (vendors are never auto-approved).
2. **Duplicate Invoice Detection**: Rejects confirmed duplicates (matching vendor identity + invoice number, case-insensitive) and flags suspicious duplicates via SHA-256 document hash or normalized content fingerprint.
3. **Missing Critical Information & OCR Clarity**: Flags missing `invoiceNumber`, `vendorName`, `totalAmount`, `currency`, `lineItems`, or low OCR confidence (< 45%).
4. **Invoice Calculation Verification**: Reconciles `quantity * unitPrice`, subtotal, tax, and grand total in integer minor units.
5. **PO Existence Check**: Rejects silent fallback if an explicit PO does not exist; flags missing/ambiguous PO matches for manual review.
6. **Vendor Mismatch Check**: Rejects invoices whose vendor does not match the matched PO vendor.
7. **Currency Mismatch Check**: Flags currency mismatches against the PO.
8. **Quantity Mismatch Check**: Verifies invoiced quantities do not exceed PO ordered or remaining quantities.
9. **Unit Price Mismatch Check**: Compares unit prices against PO unit prices within configurable tolerance (default `2%`).
10. **Total Amount Mismatch Check**: Compares invoice total against expected amount for invoiced items within configurable tolerance.
11. **Cumulative Over-Invoicing Check**: Enforces `alreadyInvoiced + invoiceTotal <= poTotal` using integer minor units and atomic MongoDB conditional `$expr` updates. **Tolerance never permits cumulative over-invoicing.**
12. **Configurable Tolerance Audit**: Records exact tolerance percentage applied.

---

## 4. Edge Case Demonstrations

All 4 edge cases are included in `public/samples/` (all clearly labeled synthetic data) and loaded via **Load Synthetic Demo Data**:

1. **Split Invoices & Cumulative Over-Invoicing**:
   - `PO-2026-101` (₹100,000) -> `INV-101-A` (₹40,000, **Approved**) -> `INV-101-B` (₹35,000, **Approved**, remaining ₹25,000) -> `INV-101-C` (₹30,000, **Rejected** for exceeding remaining balance).
2. **Missing PO Reference**:
   - `INV-202` omits the PO number while `Metro Office Tech Solutions` has two matching open POs (`PO-2026-201` and `PO-2026-202`). Flagged as **Needs Review** with both candidate POs displayed for manual selection.
3. **Duplicate Invoice With Different Formatting**:
   - `INV-101-A_Scanned_Duplicate.png` is a scanned image copy of `INV-101-A` with a different filename. Tesseract OCR extracts vendor + `INV-101-A`, and duplicate detection marks it **Rejected**.
4. **Minor Price Difference vs Major Discrepancy**:
   - Against `PO-2026-301` (unit price ₹10,000, sufficient remaining balance): `INV-301` at ₹10,100 (+1.00% <= 2% tolerance) is **Approved** with tolerance explanation; `INV-302` at ₹11,000 (+10.00% > 2% tolerance) is flagged **Needs Review**.
