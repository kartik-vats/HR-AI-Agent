import { NextRequest, NextResponse } from "next/server";
import connectDB from "../../lib/db";
import Vendor from "../../models/Vendor";
import { normalizeText } from "../../lib/normalize";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    await connectDB();
    const { searchParams } = new URL(req.url);
    const search = (searchParams.get("search") || "").trim();
    const status = searchParams.get("status") || "all";

    const query: Record<string, unknown> = {};
    if (status === "approved") query.approved = true;
    if (status === "unapproved") query.approved = false;
    if (search) {
      query.$or = [
        { vendorName: { $regex: search, $options: "i" } },
        { vendorId: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
      ];
    }

    const vendors = await Vendor.find(query).sort({ createdAt: -1 }).lean();
    return NextResponse.json({ success: true, vendors });
  } catch (error) {
    console.error("GET /api/vendors error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch vendors" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await connectDB();
    const body = await req.json();
    const vendorName = String(body.vendorName || "").trim();
    if (!vendorName) {
      return NextResponse.json(
        { success: false, error: "Vendor name is required" },
        { status: 400 }
      );
    }

    const vendorId =
      String(body.vendorId || "").trim() ||
      `VND-${Date.now().toString(36).toUpperCase()}`;

    const existing = await Vendor.findOne({ vendorId });
    if (existing) {
      return NextResponse.json(
        { success: false, error: `Vendor ID "${vendorId}" already exists` },
        { status: 409 }
      );
    }

    const vendor = await Vendor.create({
      vendorId,
      vendorName,
      normalizedName: normalizeText(vendorName),
      email: body.email ? String(body.email).trim() : null,
      gstin: body.gstin ? String(body.gstin).trim() : null,
      approved: Boolean(body.approved),
      notes: body.notes ? String(body.notes).trim() : null,
    });

    return NextResponse.json({ success: true, vendor }, { status: 201 });
  } catch (error) {
    console.error("POST /api/vendors error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create vendor" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await connectDB();
    const body = await req.json();
    const id = body.id || body._id;
    if (!id) {
      return NextResponse.json(
        { success: false, error: "Vendor id is required" },
        { status: 400 }
      );
    }

    const update: Record<string, unknown> = {};
    if (typeof body.approved === "boolean") update.approved = body.approved;
    if (typeof body.vendorName === "string" && body.vendorName.trim()) {
      update.vendorName = body.vendorName.trim();
      update.normalizedName = normalizeText(body.vendorName);
    }
    if (body.email !== undefined) update.email = body.email ? String(body.email).trim() : null;
    if (body.gstin !== undefined) update.gstin = body.gstin ? String(body.gstin).trim() : null;
    if (body.notes !== undefined) update.notes = body.notes ? String(body.notes).trim() : null;

    const vendor = await Vendor.findByIdAndUpdate(
      id,
      { $set: update },
      { returnDocument: "after" }
    );
    if (!vendor) {
      return NextResponse.json(
        { success: false, error: "Vendor not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true, vendor });
  } catch (error) {
    console.error("PATCH /api/vendors error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update vendor" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await connectDB();
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json(
        { success: false, error: "Vendor id is required" },
        { status: 400 }
      );
    }

    const deleted = await Vendor.findByIdAndDelete(id);
    if (!deleted) {
      return NextResponse.json(
        { success: false, error: "Vendor not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/vendors error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete vendor" },
      { status: 500 }
    );
  }
}
