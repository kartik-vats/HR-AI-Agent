import mongoose, { Model, Schema } from "mongoose";

export interface IVendor {
  vendorId: string;
  vendorName: string;
  normalizedName: string;
  email?: string | null;
  gstin?: string | null;
  approved: boolean;
  notes?: string | null;
  isSyntheticDemo: boolean;
}

const VendorSchema = new Schema<IVendor>(
  {
    vendorId: { type: String, required: true, trim: true },
    vendorName: { type: String, required: true, trim: true },
    normalizedName: { type: String, required: true, index: true },
    email: { type: String, default: null, trim: true },
    gstin: { type: String, default: null, trim: true },
    approved: { type: Boolean, default: false },
    notes: { type: String, default: null },
    isSyntheticDemo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

VendorSchema.index({ vendorId: 1 }, { unique: true });

const Vendor: Model<IVendor> =
  (mongoose.models.Vendor as Model<IVendor>) ||
  mongoose.model<IVendor>("Vendor", VendorSchema);

export default Vendor;
