import { z } from "zod";

const NullableString = z
  .union([z.string(), z.number(), z.null(), z.undefined()])
  .transform((val) => {
    if (val === null || val === undefined) return null;
    const s = String(val).trim();
    if (!s || s.toUpperCase() === "N/A" || s.toUpperCase() === "NULL") return null;
    return s;
  });

const NullableNumber = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform((val) => {
    if (val === null || val === undefined || val === "") return null;
    if (typeof val === "number") return Number.isFinite(val) ? val : null;
    const cleaned = String(val).replace(/[^0-9.-]/g, "");
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  });

export const LineItemZodSchema = z.object({
  itemId: NullableString.optional().default(null),
  name: z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => (v && v.trim() ? v.trim() : "Unnamed Item")),
  description: NullableString.optional().default(null),
  hsnCode: NullableString.optional().default(null),
  unit: NullableString.optional().default(null),
  quantity: NullableNumber.optional().default(null),
  unitPrice: NullableNumber.optional().default(null),
  discount: NullableNumber.optional().default(null),
  taxRate: NullableNumber.optional().default(null),
  taxAmount: NullableNumber.optional().default(null),
  subtotal: NullableNumber.optional().default(null),
  totalPrice: NullableNumber.optional().default(null),
  totalAmount: NullableNumber.optional().default(null),
  isBundled: z.boolean().optional().default(false),
  isHandwritten: z.boolean().optional().default(false),
});

export const UncertainFieldZodSchema = z.object({
  field: z.string(),
  reason: z.string(),
  supportingText: NullableString.optional().default(null),
  pageNumber: NullableNumber.optional().default(null),
});

export const ExtractionMetaZodSchema = z
  .object({
    explicitlyExtracted: z.array(z.string()).optional().default([]),
    calculatedOrInferred: z.array(z.string()).optional().default([]),
    bundledItemsDetected: z.boolean().optional().default(false),
    taxHandling: z
      .enum(["separate", "embedded", "none", "mixed"])
      .optional()
      .default("none"),
    confidenceNotes: z.array(z.string()).optional().default([]),
    uncertainFields: z.array(UncertainFieldZodSchema).optional().default([]),
    ambiguousValues: z.array(z.string()).optional().default([]),
    supportingReferences: z
      .array(
        z.object({
          field: z.string(),
          snippet: z.string(),
          page: NullableNumber.optional().default(null),
        })
      )
      .optional()
      .default([]),
  })
  .optional()
  .default({
    explicitlyExtracted: [],
    calculatedOrInferred: [],
    bundledItemsDetected: false,
    taxHandling: "none",
    confidenceNotes: [],
    uncertainFields: [],
    ambiguousValues: [],
    supportingReferences: [],
  });

export const ExtractedInvoiceZodSchema = z.object({
  documentType: z.string().optional().default("invoice"),
  invoiceNumber: NullableString.optional().default(null),
  poNumber: NullableString.optional().default(null),
  vendorId: NullableString.optional().default(null),
  vendorName: NullableString.optional().default(null),
  vendorGSTIN: NullableString.optional().default(null),
  invoiceDate: NullableString.optional().default(null),
  dueDate: NullableString.optional().default(null),
  currency: NullableString.optional().default(null),
  items: z.array(LineItemZodSchema).optional().default([]),
  subtotal: NullableNumber.optional().default(null),
  discountAmount: NullableNumber.optional().default(null),
  taxAmount: NullableNumber.optional().default(null),
  totalAmount: NullableNumber.optional().default(null),
  extractionMeta: ExtractionMetaZodSchema,
});

export const ExtractedPOZodSchema = z.object({
  documentType: z.string().optional().default("purchase_order"),
  poNumber: NullableString.optional().default(null),
  vendorId: NullableString.optional().default(null),
  vendorName: NullableString.optional().default(null),
  vendorGSTIN: NullableString.optional().default(null),
  poDate: NullableString.optional().default(null),
  deliveryDate: NullableString.optional().default(null),
  currency: NullableString.optional().default(null),
  items: z
    .array(
      z.object({
        itemId: NullableString.optional().default(null),
        name: z
          .union([z.string(), z.null(), z.undefined()])
          .transform((v) => (v && v.trim() ? v.trim() : "Unnamed Item")),
        description: NullableString.optional().default(null),
        hsnCode: NullableString.optional().default(null),
        unit: NullableString.optional().default(null),
        orderedQuantity: NullableNumber.optional().default(null),
        quantity: NullableNumber.optional().default(null),
        deliveredQuantity: NullableNumber.optional().default(null),
        unitPrice: NullableNumber.optional().default(null),
        taxRate: NullableNumber.optional().default(null),
        taxAmount: NullableNumber.optional().default(null),
        subtotal: NullableNumber.optional().default(null),
        totalPrice: NullableNumber.optional().default(null),
        totalAmount: NullableNumber.optional().default(null),
      })
    )
    .optional()
    .default([]),
  subtotal: NullableNumber.optional().default(null),
  taxAmount: NullableNumber.optional().default(null),
  totalAmount: NullableNumber.optional().default(null),
});

export const ResolutionAssistantZodSchema = z.object({
  issueSummary: z.string().min(1),
  detectedProblems: z.array(z.string()).default([]),
  financialImpact: z.string().default(""),
  recommendedActions: z.array(z.string()).default([]),
  requiredCorrections: z.array(z.string()).default([]),
  suggestedNextSteps: z.array(z.string()).default([]),
  vendorEmailDraft: z.string().default(""),
});
