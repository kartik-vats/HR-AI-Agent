import mongoose, { Model, Schema } from "mongoose";

export interface ISettings {
  key: string;
  amountTolerancePercent: number;
  ocrConfidenceThreshold: number;
  requireVendorApproval: boolean;
  baseCurrency: string;
}

const SettingsSchema = new Schema<ISettings>(
  {
    key: { type: String, required: true, unique: true, default: "default" },
    amountTolerancePercent: {
      type: Number,
      required: true,
      default: 2,
      min: 0,
      max: 100,
    },
    ocrConfidenceThreshold: {
      type: Number,
      required: true,
      default: 80,
      min: 0,
      max: 100,
    },
    requireVendorApproval: {
      type: Boolean,
      required: true,
      default: false,
    },
    baseCurrency: {
      type: String,
      required: true,
      default: "INR",
      uppercase: true,
      trim: true,
    },
  },
  { timestamps: true }
);

const Settings: Model<ISettings> =
  (mongoose.models.Settings as Model<ISettings>) ||
  mongoose.model<ISettings>("Settings", SettingsSchema);

export default Settings;
