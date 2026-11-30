import { NextResponse } from "next/server";
import connectDB from "../../lib/db";
import Invoice from "../../models/Invoice";
import PurchaseOrder from "../../models/PurchaseOrder";
import Vendor from "../../models/Vendor";

export const runtime = "nodejs";

export async function GET() {
  try {
    await connectDB();

    const [invoices, pos, vendorCount, approvedVendorCount] = await Promise.all([
      Invoice.find(
        {},
        {
          invoiceNumber: 1,
          vendorName: 1,
          matchedPoNumber: 1,
          poNumber: 1,
          totalAmount: 1,
          currency: 1,
          decision: 1,
          decisionExplanation: 1,
          sourceFileName: 1,
          ocrApplied: 1,
          createdAt: 1,
          updatedAt: 1,
        }
      )
        .sort({ updatedAt: -1 })
        .lean(),
      PurchaseOrder.find(
        {},
        {
          poNumber: 1,
          totalAmount: 1,
          invoicedAmount: 1,
          remainingAmount: 1,
          status: 1,
          currency: 1,
        }
      ).lean(),
      Vendor.countDocuments(),
      Vendor.countDocuments({ approved: true }),
    ]);

    const totalInvoices = invoices.length;
    const approvedList = invoices.filter((i) => i.decision === "APPROVED");
    const rejectedList = invoices.filter((i) => i.decision === "REJECTED");
    const reviewList = invoices.filter((i) => i.decision === "NEEDS_REVIEW");

    // Group approved value by currency (primarily INR for summary card, plus breakdown)
    const approvedByCurrency: Record<string, number> = {};
    for (const inv of approvedList) {
      const curr = inv.currency || "INR";
      approvedByCurrency[curr] = Number(
        ((approvedByCurrency[curr] || 0) + (inv.totalAmount || 0)).toFixed(2)
      );
    }

    const totalApprovedValue = approvedList.reduce(
      (sum, inv) => sum + (inv.totalAmount || 0),
      0
    );

    return NextResponse.json({
      success: true,
      summary: {
        totalInvoices,
        approvedInvoices: approvedList.length,
        rejectedInvoices: rejectedList.length,
        needsReviewInvoices: reviewList.length,
        totalApprovedValue: Number(totalApprovedValue.toFixed(2)),
        approvedByCurrency,
        totalPOs: pos.length,
        openPOs: pos.filter((p) => p.status === "Open").length,
        partiallyInvoicedPOs: pos.filter((p) => p.status === "Partially Invoiced").length,
        fullyInvoicedPOs: pos.filter((p) => p.status === "Fully Invoiced").length,
        totalVendors: vendorCount,
        approvedVendors: approvedVendorCount,
      },
      recentActivity: invoices.slice(0, 12),
    });
  } catch (error) {
    console.error("GET /api/dashboard error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load dashboard metrics" },
      { status: 500 }
    );
  }
}
