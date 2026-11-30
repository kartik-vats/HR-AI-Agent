export type ValidationStatus = "Passed" | "Failed" | "Warning" | "Not Applicable";

export type DecisionStatus = "APPROVED" | "NEEDS_REVIEW" | "REJECTED" | "PENDING";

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
  taxRate?: number | null;
  taxAmount?: number | null;
  subtotal?: number | null;
  totalPrice?: number | null;
  isBundled?: boolean;
}

export interface ExtractionMeta {
  explicitlyExtracted: string[];
  calculatedOrInferred: string[];
  bundledItemsDetected: boolean;
  taxHandling: "separate" | "embedded" | "none" | "mixed";
  confidenceNotes: string[];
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
