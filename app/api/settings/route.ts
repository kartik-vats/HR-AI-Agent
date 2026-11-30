import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../lib/db";
import Settings from "../../models/Settings";

export const runtime = "nodejs";

export async function GET() {
  try {
    await connectDB();
    let settings = await Settings.findOne({ key: "default" }).lean();
    if (!settings) {
      settings = (
        await Settings.create({ key: "default", amountTolerancePercent: 2 })
      ).toObject();
    }
    return NextResponse.json({ success: true, settings });
  } catch (error) {
    console.error("GET /api/settings error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch settings" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await connectDB();
    const body = await req.json();
    const tolerance = Number(body.amountTolerancePercent);

    if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 100) {
      return NextResponse.json(
        {
          success: false,
          error: "amountTolerancePercent must be a number between 0 and 100",
        },
        { status: 400 }
      );
    }

    const settings = await Settings.findOneAndUpdate(
      { key: "default" },
      { $set: { amountTolerancePercent: Number(tolerance.toFixed(2)) } },
      { new: true, upsert: true }
    ).lean();

    return NextResponse.json({ success: true, settings });
  } catch (error) {
    console.error("PATCH /api/settings error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update settings" },
      { status: 500 }
    );
  }
}
