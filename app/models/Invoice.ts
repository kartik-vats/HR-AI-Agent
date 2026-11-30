import mongoose, { Model, Schema, Types } from "mongoose";
import type {
  DecisionStatus,
  DiscrepancyItem,
  ExtractionMeta,
  LineItemExtracted,
  ProcessingTimelineStep,
  ValidationResultItem,
} from "../types/domain";

export interface IInvoice {
  invoiceNumber?: string | null;
  poNumber?: string | null;
  vendorId?: string | null;
  vendorName?: string | null;
  vendorNormalizedName: string;
  vendorGSTIN?: string | null;
  invoiceDate?: Date | null;
  dueDate?: Date | null;
  currency?: string | null;
  items: LineItemExtracted[];
  subtotal?: number | null;
  taxAmount?: number | null;
  totalAmount?: number | null;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  extractionMeta: ExtractionMeta;
  rawExtractedJson?: unknown;
  extractedText: string;
  ocrApplied: boolean;
  ocrConfidence?: number | null;
  sourceFileName: string;
  sourceMimeType: string;
  sourceFileData?: string | null;
  documentHash?: string | null;
  contentFingerprint?: string | null;
  purchaseOrder?: Types.ObjectId | string | null;
  matchedPoNumber?: string | null;
  candidatePurchaseOrders: Array<{
    poId: Types.ObjectId | string;
    poNumber: string;
    vendorName: string;
    totalAmount: number;
    remainingAmount: number;
    currency: string;
    score: number;
    matchReason: string;
  }>;
  decision: DecisionStatus;
  decisionExplanation: string;
  recommendedAction: string;
  validationResults: ValidationResultItem[];
  discrepancies: DiscrepancyItem[];
  processingTimeline: ProcessingTimelineStep[];
  tolerancePercentUsed: number;
  poDeducted: boolean;
  poDeductedMinor: number;
  appliedToPoId?: Types.ObjectId | string | null;
  isSyntheticDemo: boolean;
}

const InvoiceItemSchema = new Schema({
  itemId: { type: String, default: null },
  name: { type: String, required: true, trim: true },
  description: { type: String, default: null },
  hsnCode: { type: String, default: null },
  unit: { type: String, default: null },
  quantity: { type: Number, default: null, min: 0 },
  unitPrice: { type: Number, default: null, min: 0 },
  taxRate: { type: Number, default: null },
  taxAmount: { type: Number, default: null },
  subtotal: { type: Number, default: null },
  totalPrice: { type: Number, default: null },
  isBundled: { type: Boolean, default: false },
});

const ValidationResultSchema = new Schema(
  {
    ruleId: { type: String, required: true },
    ruleName: { type: String, required: true },
    status: {
      type: String,
      enum: ["Passed", "Failed", "Warning", "Not Applicable"],
      required: true,
    },
    message: { type: String, required: true },
    expected: { type: Schema.Types.Mixed, default: null },
    actual: { type: Schema.Types.Mixed, default: null },
  },
  { _id: false }
);

const DiscrepancySchema = new Schema(
  {
    field: { type: String, required: true },
    itemName: { type: String, default: null },
    expected: { type: Schema.Types.Mixed, default: null },
    actual: { type: Schema.Types.Mixed, default: null },
    reason: { type: String, required: true },
    severity: {
      type: String,
      enum: ["info", "warning", "critical"],
      default: "warning",
    },
  },
  { _id: false }
);

const TimelineStepSchema = new Schema(
  {
    step: { type: Number, required: true },
    name: { type: String, required: true },
    status: {
      type: String,
      enum: ["completed", "skipped", "failed"],
      required: true,
    },
    timestamp: { type: Date, default: Date.now },
    detail: { type: String, required: true },
  },
  { _id: false }
);

const CandidatePOSchema = new Schema(
  {
    poId: { type: Schema.Types.ObjectId, ref: "PurchaseOrder" },
    poNumber: String,
    vendorName: String,
    totalAmount: Number,
    remainingAmount: Number,
    currency: String,
    score: Number,
    matchReason: String,
  },
  { _id: false }
);

const InvoiceSchema = new Schema<IInvoice>(
  {
    invoiceNumber: { type: String, default: null, trim: true, index: true },
    poNumber: { type: String, default: null, trim: true, index: true },
    vendorId: { type: String, default: null, trim: true },
    vendorName: { type: String, default: null, trim: true },
    vendorNormalizedName: { type: String, default: "", index: true },
    vendorGSTIN: { type: String, default: null, trim: true },
    invoiceDate: { type: Date, default: null },
    dueDate: { type: Date, default: null },
    currency: { type: String, default: null, trim: true },
    items: { type: [InvoiceItemSchema], default: [] },
    subtotal: { type: Number, default: null },
    taxAmount: { type: Number, default: null },
    totalAmount: { type: Number, default: null },
    subtotalMinor: { type: Number, default: 0 },
    taxMinor: { type: Number, default: 0 },
    totalMinor: { type: Number, default: 0 },
    extractionMeta: {
      explicitlyExtracted: { type: [String], default: [] },
      calculatedOrInferred: { type: [String], default: [] },
      bundledItemsDetected: { type: Boolean, default: false },
      taxHandling: {
        type: String,
        enum: ["separate", "embedded", "none", "mixed"],
        default: "none",
      },
      confidenceNotes: { type: [String], default: [] },
    },
    rawExtractedJson: { type: Schema.Types.Mixed, default: null },
    extractedText: { type: String, default: "" },
    ocrApplied: { type: Boolean, default: false },
    ocrConfidence: { type: Number, default: null },
    sourceFileName: { type: String, default: "invoice" },
    sourceMimeType: { type: String, default: "application/octet-stream" },
    sourceFileData: { type: String, default: null },
    documentHash: { type: String, default: null, index: true },
    contentFingerprint: { type: String, default: null, index: true },
    purchaseOrder: {
      type: Schema.Types.ObjectId,
      ref: "PurchaseOrder",
      default: null,
    },
    matchedPoNumber: { type: String, default: null },
    candidatePurchaseOrders: { type: [CandidatePOSchema], default: [] },
    decision: {
      type: String,
      enum: ["APPROVED", "NEEDS_REVIEW", "REJECTED", "PENDING"],
      default: "PENDING",
      index: true,
    },
    decisionExplanation: { type: String, default: "" },
    recommendedAction: { type: String, default: "" },
    validationResults: { type: [ValidationResultSchema], default: [] },
    discrepancies: { type: [DiscrepancySchema], default: [] },
    processingTimeline: { type: [TimelineStepSchema], default: [] },
    tolerancePercentUsed: { type: Number, default: 2 },
    poDeducted: { type: Boolean, default: false },
    poDeductedMinor: { type: Number, default: 0 },
    appliedToPoId: {
      type: Schema.Types.ObjectId,
      ref: "PurchaseOrder",
      default: null,
    },
    isSyntheticDemo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

const Invoice: Model<IInvoice> =
  (mongoose.models.Invoice as Model<IInvoice>) ||
  mongoose.model<IInvoice>("Invoice", InvoiceSchema);

export default Invoice;
