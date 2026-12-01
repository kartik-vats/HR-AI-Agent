import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../lib/db";
import { computeBusinessAnalytics } from "../../lib/analytics";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    await connectDB();
    const { searchParams } = new URL(req.url);

    const analytics = await computeBusinessAnalytics({
      range: searchParams.get("range") || "all",
      startDate: searchParams.get("startDate"),
      endDate: searchParams.get("endDate"),
      vendor: searchParams.get("vendor"),
      poStatus: searchParams.get("poStatus"),
      invoiceStatus: searchParams.get("invoiceStatus"),
      paymentStatus: searchParams.get("paymentStatus"),
      extractionMethod: searchParams.get("extractionMethod"),
      discrepancyCategory: searchParams.get("discrepancyCategory"),
    });

    return NextResponse.json({
      success: true,
      ...analytics,
    });
  } catch (error) {
    console.error("GET /api/analytics error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to compute business analytics" },
      { status: 500 }
    );
  }
}
