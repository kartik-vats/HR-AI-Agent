import mongoose, { Model, Schema } from "mongoose";

export interface IExchangeRate {
  baseCurrency: string;
  targetCurrency: string;
  rate: number;
  effectiveDate: string; // YYYY-MM-DD
  provider: string;
  isHistorical: boolean;
  fetchedAt: Date;
}

const ExchangeRateSchema = new Schema<IExchangeRate>(
  {
    baseCurrency: { type: String, required: true, uppercase: true, trim: true },
    targetCurrency: { type: String, required: true, uppercase: true, trim: true },
    rate: { type: Number, required: true, min: 0 },
    effectiveDate: { type: String, required: true, trim: true },
    provider: { type: String, default: "frankfurter", trim: true },
    isHistorical: { type: Boolean, default: false },
    fetchedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

ExchangeRateSchema.index(
  { baseCurrency: 1, targetCurrency: 1, effectiveDate: 1 },
  { unique: true }
);

const ExchangeRate: Model<IExchangeRate> =
  (mongoose.models.ExchangeRate as Model<IExchangeRate>) ||
  mongoose.model<IExchangeRate>("ExchangeRate", ExchangeRateSchema);

export default ExchangeRate;
