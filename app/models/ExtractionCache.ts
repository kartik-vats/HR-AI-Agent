import mongoose, { Model, Schema } from "mongoose";

export interface IExtractionCache {
  documentHash: string;
  documentKind: "invoice" | "purchase_order";
  engine: string;
  aiProvider: string | null;
  aiModel: string | null;
  extractedText: string;
  rawJson: unknown;
  normalizedData: unknown;
  ocrApplied: boolean;
  ocrConfidence: number | null;
  ocrWordConfidences: Array<{ text: string; confidence: number; mappedField?: string | null }>;
  imageQualityWarnings: string[];
  preprocessingSteps: string[];
  pageExtractionSummary: string[];
}

const ExtractionCacheSchema = new Schema<IExtractionCache>(
  {
    documentHash: { type: String, required: true, index: true },
    documentKind: {
      type: String,
      enum: ["invoice", "purchase_order"],
      required: true,
    },
    engine: { type: String, required: true },
    aiProvider: { type: String, default: null },
    aiModel: { type: String, default: null },
    extractedText: { type: String, default: "" },
    rawJson: { type: Schema.Types.Mixed, default: null },
    normalizedData: { type: Schema.Types.Mixed, default: null },
    ocrApplied: { type: Boolean, default: false },
    ocrConfidence: { type: Number, default: null },
    ocrWordConfidences: { type: Schema.Types.Mixed, default: [] } as unknown as undefined,
    imageQualityWarnings: { type: [String], default: [] },
    preprocessingSteps: { type: [String], default: [] },
    pageExtractionSummary: { type: [String], default: [] },
  },
  { timestamps: true }
);

ExtractionCacheSchema.index({ documentHash: 1, documentKind: 1 }, { unique: true });

const ExtractionCache: Model<IExtractionCache> =
  (mongoose.models.ExtractionCache as Model<IExtractionCache>) ||
  mongoose.model<IExtractionCache>("ExtractionCache", ExtractionCacheSchema);

export default ExtractionCache;
