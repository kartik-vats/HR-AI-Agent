import mongoose, { Model, Schema } from "mongoose";

export interface IPOItemDoc {
  itemId?: string | null;
  name: string;
  description?: string | null;
  hsnCode?: string | null;
  unit?: string | null;
  orderedQuantity: number;
  deliveredQuantity?: number | null;
  invoicedQuantity: number;
  unitPrice: number;
  taxRate?: number | null;
  taxAmount?: number | null;
  subtotal?: number | null;
  totalPrice?: number | null;
  unitPriceMinor: number;
  totalPriceMinor: number;
}

export interface IPurchaseOrder {
  poNumber: string;
  vendorId?: string | null;
  vendorName: string;
  vendorNormalizedName: string;
  vendorGSTIN?: string | null;
  poDate?: Date | null;
  deliveryDate?: Date | null;
  currency: string;
  originalCurrency?: string | null;
  normalizedCurrency?: string | null;
  normalizedTotalAmount?: number | null;
  exchangeRateUsed?: number | null;
  exchangeRateDate?: string | null;
  exchangeRateProvider?: string | null;
  items: IPOItemDoc[];
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  invoicedAmount: number;
  remainingAmount: number;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  invoicedMinor: number;
  remainingMinor: number;
  status: "Open" | "Partially Invoiced" | "Fully Invoiced";
  deliveryStatus?: "Unknown" | "Pending" | "Partially Fulfilled" | "Completed";
  sourceFileName?: string | null;
  sourceMimeType?: string | null;
  extractedText?: string | null;
  extractedJson?: unknown;
  documentHash?: string | null;
  isSyntheticDemo: boolean;
}

const POItemSchema = new Schema<IPOItemDoc>({
  itemId: { type: String, default: null },
  name: { type: String, required: true, trim: true },
  description: { type: String, default: null },
  hsnCode: { type: String, default: null },
  unit: { type: String, default: null },
  orderedQuantity: { type: Number, required: true, min: 0 },
  deliveredQuantity: { type: Number, default: null, min: 0 },
  invoicedQuantity: { type: Number, default: 0, min: 0 },
  unitPrice: { type: Number, required: true, min: 0 },
  taxRate: { type: Number, default: null },
  taxAmount: { type: Number, default: null },
  subtotal: { type: Number, default: null },
  totalPrice: { type: Number, default: null },
  unitPriceMinor: { type: Number, default: 0 },
  totalPriceMinor: { type: Number, default: 0 },
});

const PurchaseOrderSchema = new Schema<IPurchaseOrder>(
  {
    poNumber: { type: String, required: true, trim: true },
    vendorId: { type: String, default: null, trim: true },
    vendorName: { type: String, required: true, trim: true },
    vendorNormalizedName: { type: String, default: "", index: true },
    vendorGSTIN: { type: String, default: null, trim: true },
    poDate: { type: Date, default: null },
    deliveryDate: { type: Date, default: null },
    currency: { type: String, default: "INR", trim: true },
    originalCurrency: { type: String, default: null, trim: true },
    normalizedCurrency: { type: String, default: "INR", trim: true },
    normalizedTotalAmount: { type: Number, default: null },
    exchangeRateUsed: { type: Number, default: null },
    exchangeRateDate: { type: String, default: null },
    exchangeRateProvider: { type: String, default: null },
    items: { type: [POItemSchema], default: [] },
    subtotal: { type: Number, default: 0 },
    taxAmount: { type: Number, default: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    invoicedAmount: { type: Number, default: 0, min: 0 },
    remainingAmount: { type: Number, default: 0 },
    subtotalMinor: { type: Number, default: 0 },
    taxMinor: { type: Number, default: 0 },
    totalMinor: { type: Number, default: 0 },
    invoicedMinor: { type: Number, default: 0 },
    remainingMinor: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ["Open", "Partially Invoiced", "Fully Invoiced"],
      default: "Open",
    },
    deliveryStatus: {
      type: String,
      enum: ["Unknown", "Pending", "Partially Fulfilled", "Completed"],
      default: "Unknown",
    },
    sourceFileName: { type: String, default: null },
    sourceMimeType: { type: String, default: null },
    extractedText: { type: String, default: null },
    extractedJson: { type: Schema.Types.Mixed, default: null },
    documentHash: { type: String, default: null },
    isSyntheticDemo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

PurchaseOrderSchema.index({ poNumber: 1 }, { unique: true });

const PurchaseOrder: Model<IPurchaseOrder> =
  (mongoose.models.PurchaseOrder as Model<IPurchaseOrder>) ||
  mongoose.model<IPurchaseOrder>("PurchaseOrder", PurchaseOrderSchema);

export default PurchaseOrder;
