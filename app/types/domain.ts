export type ValidationStatus = "Passed" | "Failed" | "Warning" | "Not Applicable";

export type DecisionStatus = "APPROVED" | "NEEDS_REVIEW" | "REJECTED" | "PENDING";

export type ExtractionStatus =
  | "Uploaded"
  | "Processing"
  | "Extracted Successfully"
  | "Needs Review"
  | "Processing Failed"
  | "Manually Verified";

export type ExtractionEngine =
  | "text_groq"
  | "gemini"
  | "qwen_vision"
  | "tesseract"
  | "hybrid_pdf"
  | "spreadsheet"
  | "manual";

export type PaymentStatus = "Unpaid" | "Partially Paid" | "Paid";

export type POStatus = "Open" | "Partially Invoiced" | "Fully Invoiced";

export type TimelineStepStatus = "completed" | "skipped" | "failed";

export interface LineItemExtracted {
  itemId: string | null;
  name: string;
  description?: string | null;
  hsnCode?: string | null;
  unit?: string | null;
  quantity: number | null;
  unitPrice: number | null;
  discount?: number | null;
  taxRate?: number | null;
  taxAmount?: number | null;
  subtotal?: number | null;
  totalPrice?: number | null;
  isBundled?: boolean;
  isHandwritten?: boolean;
}

export interface ExtractionFieldUncertainty {
  field: string;
  reason: string;
  supportingText?: string | null;
  pageNumber?: number | null;
}

export interface ExtractionFieldConflict {
  field: string;
  previousValue: string | number | null;
  newValue: string | number | null;
  previousEngine: string;
  newEngine: string;
}

export interface OcrWordConfidence {
  text: string;
  confidence: number;
  mappedField?: string | null;
}

export interface ExtractionMeta {
  explicitlyExtracted: string[];
  calculatedOrInferred: string[];
  bundledItemsDetected: boolean;
  taxHandling: "separate" | "embedded" | "none" | "mixed";
  confidenceNotes: string[];
  uncertainFields?: ExtractionFieldUncertainty[];
  ambiguousValues?: string[];
  supportingReferences?: Array<{
    field: string;
    snippet: string;
    page?: number | null;
  }>;
}

export interface ExtractedInvoiceData {
  documentType: "invoice";
  invoiceNumber: string | null;
  poNumber: string | null;
  vendorId: string | null;
  vendorName: string | null;
  vendorGSTIN?: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string | null;
  items: LineItemExtracted[];
  subtotal: number | null;
  discountAmount?: number | null;
  taxAmount: number | null;
  totalAmount: number | null;
  extractionMeta: ExtractionMeta;
}

export interface ExtractedPOData {
  documentType: "purchase_order";
  poNumber: string | null;
  vendorId: string | null;
  vendorName: string | null;
  vendorGSTIN?: string | null;
  poDate: string | null;
  deliveryDate?: string | null;
  currency: string | null;
  items: Array<{
    itemId: string | null;
    name: string;
    description?: string | null;
    hsnCode?: string | null;
    unit?: string | null;
    orderedQuantity: number | null;
    deliveredQuantity?: number | null;
    unitPrice: number | null;
    taxRate?: number | null;
    taxAmount?: number | null;
    subtotal?: number | null;
    totalPrice?: number | null;
  }>;
  subtotal: number | null;
  taxAmount: number | null;
  totalAmount: number | null;
}

export interface ValidationResultItem {
  ruleId: string;
  ruleName: string;
  status: ValidationStatus;
  message: string;
  expected?: string | number | null;
  actual?: string | number | null;
}

export interface DiscrepancyItem {
  field: string;
  itemName?: string | null;
  expected: string | number | null;
  actual: string | number | null;
  reason: string;
  severity: "info" | "warning" | "critical";
}

export interface ProcessingTimelineStep {
  step: number;
  name: string;
  status: TimelineStepStatus;
  timestamp: string;
  detail: string;
}

export interface CandidatePOMatch {
  poId: string;
  poNumber: string;
  vendorName: string;
  totalAmount: number;
  remainingAmount: number;
  currency: string;
  score: number;
  matchReason: string;
}

export interface CorrectionHistoryEntry {
  timestamp: string;
  originalValues: Record<string, unknown>;
  correctedValues: Record<string, unknown>;
  reason: string;
  previousDecision: string;
  updatedDecision: string;
  originalExtractionMethod: string;
  manualVerificationStatus: string;
}

export interface PaymentRecordItem {
  _id?: string;
  amount: number;
  currency: string;
  exchangeRateUsed: number;
  amountInBaseCurrency: number;
  paymentDate: string;
  reference: string | null;
  method: string | null;
  notes?: string | null;
  recordedAt: string;
}

export interface ResolutionAssistantOutput {
  issueSummary: string;
  detectedProblems: string[];
  financialImpact: string;
  recommendedActions: string[];
  requiredCorrections: string[];
  suggestedNextSteps: string[];
  vendorEmailDraft: string;
  generatedAt: string;
  model: string;
  invalidated?: boolean;
}
