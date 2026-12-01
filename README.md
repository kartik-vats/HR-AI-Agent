# InvoiceVerify — AI Invoice Processing, Multimodal Extraction & Procurement Intelligence

InvoiceVerify is a Next.js + TypeScript + MongoDB application for intelligent vendor invoice processing, multi-engine multimodal extraction, currency-aware purchase order matching, human-in-the-loop verification, AI-powered resolution guidance, payment tracking, and business impact analytics.

## 1. Setup Instructions

### Prerequisites
- Node.js 20+ (verified on Node v24.17.0)
- MongoDB instance (local or Atlas)
- Groq API key (`GROQ_API_KEY`)
- Google Gemini API key (`GEMINI_API_KEY`) for primary multimodal vision extraction (optional if testing text/Qwen/Tesseract fallback)

### Environment Variables
Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

```env
GROQ_API_KEY=your_groq_api_key
MONGODB_URI=mongodb://localhost:27017/invoice_verify
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3.8-flash
```

All API keys remain strictly server-side inside Next.js Route Handlers.

### Install & Run

```bash
npm install
npm run generate:samples   # generates synthetic printed, handwritten, blurry, rotated, and USD sample docs
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and click **Load Demo Data** to populate 4 synthetic vendors, 4 Purchase Orders, and 8 invoices covering partial payments, overdue balances, cumulative over-invoicing, ambiguous POs, scanned duplicates, tolerance boundaries, and handwritten review.

### Verification Commands

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

---

## 2. Multimodal Extraction & Fallback Architecture

1. **Page-Level Document Classification**:
   - **Machine-Readable PDFs, DOCX, TXT, CSV/XLSX**: Uses existing local text/spreadsheet extraction + Groq (`openai/gpt-oss-120b`), avoiding unnecessary vision API calls.
   - **Mixed PDFs**: Classifies each page individually (`pdfjs-dist`), extracts machine pages via text + Groq, rasterizes scanned pages to PNG (`@napi-rs/canvas`), and merges line items without duplicating entries.
   - **Scanned PDFs & Images (PNG, JPG, JPEG)**:
     - **Sharp Image Quality & Selective Preprocessing**: Inspects contrast, EXIF orientation, resolution, and Laplacian blur variance (`app/lib/imagePreprocess.ts`). Applies gentle grayscale, contrast normalization, median denoising, and sharpening only when beneficial. Original images are preserved separately.
     - **Primary Multimodal Engine**: **Gemini 3.8 Flash** (`@google/genai`, `GEMINI_MODEL`), receiving original images/PDFs directly with strict Zod schema validation (`app/lib/schemas.ts`). Never fabricates missing/unreadable fields or artificial AI confidence percentages.
2. **Strict Technical-Failure-Only Fallback**:
   - Priority order for scanned documents/images:
     1. **Gemini 3.8 Flash** (`GEMINI_API_KEY`)
     2. **Qwen Vision** (`qwen/qwen3.8-27b` via existing `GROQ_API_KEY`)
     3. **Tesseract.js** (local OCR with overall + word-level confidence mapped to critical fields against a configurable initial threshold of `80%`)
   - Fallbacks trigger **only** on technical failures (rate limit `429`, `5xx` outages, network/timeout errors, model/config unavailability).
   - Unreadable handwriting, uncertain values, missing fields, or arithmetic mismatches immediately enter **Needs Review** rather than silently switching models.
3. **SHA-256 Extraction Caching**: Cached in MongoDB `ExtractionCache` to skip duplicate AI calls while still executing deterministic validation.

---

## 3. Human-in-the-Loop Review & AI Resolution Assistant

- **Needs Review Workflow (`/invoice/[id]`)**:
  - View original document preview side-by-side with extracted fields; uncertain/missing fields are subtly highlighted.
  - Manual extraction buttons: **Retry Extraction**, **Process with Gemini**, **Process with Qwen Vision**, **Process with Tesseract**, and **Upload Clearer Document**. Conflicts with previously verified values are highlighted without overwriting verified records.
  - Edit extracted fields, select PO and currency manually, enter correction reason, and revalidate (enforcing mandatory duplicate and PO-cap safeguards, atomically reconciling prior PO allocations). Full correction history is stored in MongoDB.
- **AI-Powered Resolution Assistant**:
  - Available on `NEEDS_REVIEW` and `REJECTED` invoices via Groq (`openai/gpt-oss-120b`).
  - Receives deterministic validation outcomes, discrepancies, remaining PO balances, and FX snapshots; outputs issue summary, detected problems, financial impact, recommended actions, and a **Copy Email** vendor draft. Saved in MongoDB and automatically invalidated if the invoice changes.

---

## 4. Global Currency Conversion & Payment Tracking

- **Default Base Currency**: `INR` (Indian Rupee). Original currencies (`INR`, `USD`, `EUR`, `GBP`, `AED`, `JPY`, `CAD`, `AUD`, `SGD`, etc.) and amounts are always preserved untouched.
- **Frankfurter v2 API + MongoDB Caching (`app/lib/currency.ts`, `app/models/ExchangeRate.ts`)**:
  - Uses historical Frankfurter rates (`https://api.frankfurter.dev/v2/rates`) for invoice normalization and cross-currency PO reconciliation, and latest reference rates for dashboard display.
  - Uses `decimal.js` and `Intl.NumberFormat`. Falls back to cached MongoDB rates with a stale-rate warning if offline, and never fabricates rates or assumes `1:1`.
- **Payment Tracking**:
  - Record multiple partial or full payments against `APPROVED` invoices (`Unpaid`, `Partially Paid`, `Paid`) with atomic conditional updates preventing overpayment.

---

## 5. Business Intelligence, Business Impact & Themes

- **Homepage (`/`)**: Executive BI dashboard with clickable financial summary cards, payment overview, pending work & delivery vs. invoicing distinction, deterministic Business Insights, prioritized Action Required queue, and Recharts visualizations.
- **Business Impact (`/impact`)**: Detailed financial risk & cost prevention (mutually exclusive buckets to avoid double-counting), payment aging analysis (`Not Yet Due`, `1–30`, `31–60`, `61–90`, `>90` days, `Due Date Unavailable`), operational efficiency metrics, vendor insights, and multi-filter drill-downs.
- **Light Mode & Dark Mode**: Default crisp Light Mode plus Charcoal (`#171717` / `#262626`) and Warm Orange (`#F97316`) Dark Mode, instant toggle in the header persisted in `localStorage` without hydration flash.
