import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../../lib/db";
import { getAllReferenceRates, SUPPORTED_CURRENCIES } from "../../../lib/currency";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    await connectDB();
    const { searchParams } = new URL(req.url);
    const base = searchParams.get("base") || "INR";
    const result = await getAllReferenceRates(base);

    return NextResponse.json({
      success: true,
      supportedCurrencies: SUPPORTED_CURRENCIES,
      ...result,
    });
  } catch (error) {
    console.error("GET /api/currency/rates error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load exchange rates" },
      { status: 500 }
    );
  }
}
