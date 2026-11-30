import mongoose, { Model, Schema } from "mongoose";

export interface ISettings {
  key: string;
  amountTolerancePercent: number;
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
  },
  { timestamps: true }
);

const Settings: Model<ISettings> =
  (mongoose.models.Settings as Model<ISettings>) ||
  mongoose.model<ISettings>("Settings", SettingsSchema);

export default Settings;
