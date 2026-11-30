import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../lib/db";
import Invoice from "../../models/Invoice";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    await connectDB();
    const { searchParams } = new URL(req.url);
    const decision = searchParams.get("decision") || "all";
    const search = (searchParams.get("search") || "").trim();

    const query: Record<string, unknown> = {};
    if (decision && decision !== "all") {
      query.decision = decision;
    }
    if (search) {
      query.$or = [
        { invoiceNumber: { $regex: search, $options: "i" } },
        { vendorName: { $regex: search, $options: "i" } },
        { poNumber: { $regex: search, $options: "i" } },
        { matchedPoNumber: { $regex: search, $options: "i" } },
        { sourceFileName: { $regex: search, $options: "i" } },
      ];
    }

    const invoices = await Invoice.find(query, { sourceFileData: 0 })
      .sort({ createdAt: -1 })
      .lean();

    return NextResponse.json({ success: true, invoices });
  } catch (error) {
    console.error("GET /api/invoice error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch invoices" },
      { status: 500 }
    );
  }
}
