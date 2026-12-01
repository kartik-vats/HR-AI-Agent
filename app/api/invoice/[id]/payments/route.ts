import { NextRequest, NextResponse } from "next/server";
import Decimal from "decimal.js";
import connectDB from "../../../../lib/db";
import Invoice from "../../../../models/Invoice";
import { getExchangeRate } from "../../../../lib/currency";
import { fromMinor, normalizeCurrency, toMinor } from "../../../../lib/money";

export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    await connectDB();
    const { id } = await ctx.params;
    const body = await req.json();

    const rawAmount = Number(body.amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return NextResponse.json(
        { success: false, error: "Payment amount must be a positive number." },
        { status: 400 }
      );
    }

    const invoice = await Invoice.findById(id).lean();
    if (!invoice) {
      return NextResponse.json(
        { success: false, error: "Invoice not found" },
        { status: 404 }
      );
    }

    if (invoice.decision !== "APPROVED") {
      return NextResponse.json(
        {
          success: false,
          error: "Payments can only be recorded against APPROVED invoices.",
        },
        { status: 400 }
      );
    }

    const invCurrency = normalizeCurrency(invoice.originalCurrency || invoice.currency || "INR");
    const payCurrency = normalizeCurrency(body.currency || invCurrency);
    const payDate = body.paymentDate
      ? String(body.paymentDate).slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    // Convert payment into invoice currency if different
    let rateToInv = 1;
    if (payCurrency !== invCurrency) {
      const fx = await getExchangeRate({
        fromCurrency: payCurrency,
        toCurrency: invCurrency,
        date: payDate,
      });
      if (!fx) {
        return NextResponse.json(
          {
            success: false,
            error: `Cannot record payment in ${payCurrency} for ${invCurrency} invoice: exchange rate unavailable.`,
          },
          { status: 422 }
        );
      }
      rateToInv = fx.rate;
    }

    // Also compute payment in INR base currency for reporting
    let rateToInr = 1;
    if (payCurrency !== "INR") {
      const fxInr = await getExchangeRate({
        fromCurrency: payCurrency,
        toCurrency: "INR",
        date: payDate,
      });
      if (fxInr) rateToInr = fxInr.rate;
      else if (invoice.exchangeRateUsed && payCurrency === invCurrency) {
        rateToInr = invoice.exchangeRateUsed;
      }
    }

    const paymentInInvCurrency = new Decimal(rawAmount)
      .times(rateToInv)
      .toDecimalPlaces(2)
      .toNumber();
    const paymentInBaseInr = new Decimal(rawAmount)
      .times(rateToInr)
      .toDecimalPlaces(2)
      .toNumber();

    const paymentMinor = toMinor(paymentInInvCurrency, invCurrency);
    const factor = invCurrency === "JPY" ? 1 : 100;
    const totalMinor = invoice.totalMinor || toMinor(invoice.totalAmount ?? 0, invCurrency);

    const paymentRecord = {
      amount: rawAmount,
      currency: payCurrency,
      exchangeRateUsed: rateToInv,
      amountInBaseCurrency: paymentInBaseInr,
      paymentDate: payDate,
      reference: body.reference ? String(body.reference).trim() : null,
      method: body.method ? String(body.method).trim() : null,
      notes: body.notes ? String(body.notes).trim() : null,
      recordedAt: new Date().toISOString(),
    };

    // Atomic conditional update: totalPaidMinor + paymentMinor <= totalMinor
    const updated = await Invoice.findOneAndUpdate(
      {
        _id: id,
        decision: "APPROVED",
        $expr: {
          $lte: [
            { $add: [{ $ifNull: ["$totalPaidMinor", 0] }, paymentMinor] },
            totalMinor,
          ],
        },
      },
      [
        {
          $set: {
            totalPaidMinor: {
              $add: [{ $ifNull: ["$totalPaidMinor", 0] }, paymentMinor],
            },
            remainingPayableMinor: {
              $max: [
                0,
                {
                  $subtract: [
                    totalMinor,
                    { $add: [{ $ifNull: ["$totalPaidMinor", 0] }, paymentMinor] },
                  ],
                },
              ],
            },
            totalPaidAmount: {
              $round: [
                {
                  $divide: [
                    { $add: [{ $ifNull: ["$totalPaidMinor", 0] }, paymentMinor] },
                    factor,
                  ],
                },
                2,
              ],
            },
            remainingPayableAmount: {
              $round: [
                {
                  $divide: [
                    {
                      $max: [
                        0,
                        {
                          $subtract: [
                            totalMinor,
                            { $add: [{ $ifNull: ["$totalPaidMinor", 0] }, paymentMinor] },
                          ],
                        },
                      ],
                    },
                    factor,
                  ],
                },
                2,
              ],
            },
            paymentStatus: {
              $cond: [
                {
                  $gte: [
                    { $add: [{ $ifNull: ["$totalPaidMinor", 0] }, paymentMinor] },
                    totalMinor,
                  ],
                },
                "Paid",
                "Partially Paid",
              ],
            },
            paymentHistory: {
              $concatArrays: [{ $ifNull: ["$paymentHistory", []] }, [paymentRecord]],
            },
          },
        },
      ],
      { returnDocument: "after", updatePipeline: true, includeResultMetadata: false }
    );

    if (!updated) {
      const remaining = fromMinor(
        Math.max(0, totalMinor - (invoice.totalPaidMinor || 0)),
        invCurrency
      );
      return NextResponse.json(
        {
          success: false,
          error: `Payment of ${paymentInInvCurrency} ${invCurrency} exceeds remaining payable balance (${remaining} ${invCurrency}).`,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      invoice: updated,
    });
  } catch (error) {
    console.error("POST /api/invoice/[id]/payments error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to record payment" },
      { status: 500 }
    );
  }
}
