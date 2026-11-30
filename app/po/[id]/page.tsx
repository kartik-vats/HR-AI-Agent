"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { StatusBadge } from "../../components/StatusBadge";
import { formatMoney } from "../../lib/money";

interface POItem {
  itemId?: string | null;
  name: string;
  description?: string | null;
  orderedQuantity: number;
  invoicedQuantity?: number;
  unitPrice: number;
  totalPrice?: number | null;
}

interface PurchaseOrderDetail {
  _id: string;
  poNumber: string;
  vendorId?: string | null;
  vendorName: string;
  vendorGSTIN?: string | null;
  poDate?: string | null;
  currency: string;
  items: POItem[];
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  invoicedAmount: number;
  remainingAmount: number;
  status: string;
  sourceFileName?: string | null;
  extractedText?: string | null;
  extractedJson?: unknown;
}

interface LinkedInvoice {
  _id: string;
  invoiceNumber: string | null;
  vendorName: string | null;
  totalAmount: number | null;
  currency: string | null;
  decision: string;
  decisionExplanation: string;
  createdAt: string;
}

export default function PurchaseOrderDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params.id;

  const [po, setPo] = useState<PurchaseOrderDetail | null>(null);
  const [linkedInvoices, setLinkedInvoices] = useState<LinkedInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [editVendorName, setEditVendorName] = useState("");
  const [editVendorId, setEditVendorId] = useState("");
  const [editTotalAmount, setEditTotalAmount] = useState("");
  const [editTaxAmount, setEditTaxAmount] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const loadDetail = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch(`/api/po/${id}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "PO not found");
        if (!active) return;
        setPo(data.purchaseOrder);
        setLinkedInvoices(data.linkedInvoices || []);
        setEditVendorName(data.purchaseOrder.vendorName || "");
        setEditVendorId(data.purchaseOrder.vendorId || "");
        setEditTotalAmount(String(data.purchaseOrder.totalAmount ?? 0));
        setEditTaxAmount(String(data.purchaseOrder.taxAmount ?? 0));
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load PO");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [id, refreshKey]);

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/po/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vendorName: editVendorName,
          vendorId: editVendorId || null,
          taxAmount: Number(editTaxAmount),
          totalAmount: Number(editTotalAmount),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Update failed");
      setEditing(false);
      setMessage("Purchase order updated.");
      await loadDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    try {
      const res = await fetch(`/api/po/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Delete failed");
      router.push("/po");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  if (loading) return <p className="text-sm text-slate-600">Loading Purchase Order...</p>;
  if (!po) {
    return (
      <div className="space-y-3">
        <Link href="/po" className="text-sm font-medium text-blue-600 hover:underline">
          ← Back to Purchase Orders
        </Link>
        <p className="text-sm text-rose-700">{error || "Purchase Order not found."}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/po" className="text-sm font-medium text-blue-600 hover:underline">
            ← Back to Purchase Orders
          </Link>
          <div className="mt-2 flex items-center gap-3">
            <h1 className="text-2xl font-bold text-slate-900">{po.poNumber}</h1>
            <StatusBadge status={po.status} />
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Vendor: <span className="font-medium text-slate-900">{po.vendorName}</span>
            {po.vendorId ? ` (${po.vendorId})` : ""} &middot; Currency: {po.currency}
            {po.poDate ? ` · PO Date: ${new Date(po.poDate).toLocaleDateString()}` : ""}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setEditing((v) => !v)}
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            {editing ? "Cancel Edit" : "Edit PO"}
          </button>
          <button
            onClick={handleDelete}
            className="rounded-md border border-rose-200 bg-white px-3.5 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50"
          >
            Delete PO
          </button>
        </div>
      </div>

      {message && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {editing && (
        <form
          onSubmit={handleSaveEdit}
          className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-white p-5 sm:grid-cols-4"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700">Vendor Name</label>
            <input
              type="text"
              required
              value={editVendorName}
              onChange={(e) => setEditVendorName(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Vendor ID</label>
            <input
              type="text"
              value={editVendorId}
              onChange={(e) => setEditVendorId(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Tax Amount</label>
            <input
              type="number"
              step="any"
              value={editTaxAmount}
              onChange={(e) => setEditTaxAmount(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Total Amount</label>
            <input
              type="number"
              step="any"
              value={editTotalAmount}
              onChange={(e) => setEditTotalAmount(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-4 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      )}

      {/* Balance Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">Subtotal / Tax</p>
          <p className="mt-1 text-lg font-semibold text-slate-900">
            {formatMoney(po.subtotal, po.currency)} / {formatMoney(po.taxAmount, po.currency)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">PO Total</p>
          <p className="mt-1 text-xl font-bold text-slate-900">
            {formatMoney(po.totalAmount, po.currency)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">Already Invoiced</p>
          <p className="mt-1 text-xl font-bold text-amber-700">
            {formatMoney(po.invoicedAmount, po.currency)}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase text-slate-500">Remaining Balance</p>
          <p className="mt-1 text-xl font-bold text-emerald-700">
            {formatMoney(po.remainingAmount, po.currency)}
          </p>
        </div>
      </div>

      {/* Line Items */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Line Items</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Item</th>
                <th className="px-5 py-3">Ordered Qty</th>
                <th className="px-5 py-3">Invoiced Qty</th>
                <th className="px-5 py-3">Remaining Qty</th>
                <th className="px-5 py-3">Unit Price</th>
                <th className="px-5 py-3">Total Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {po.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-6 text-center text-slate-500">
                    No line items recorded.
                  </td>
                </tr>
              )}
              {po.items.map((item, idx) => {
                const invoicedQty = item.invoicedQuantity || 0;
                const remainingQty = Math.max(0, item.orderedQuantity - invoicedQty);
                return (
                  <tr key={idx}>
                    <td className="px-5 py-3 font-medium text-slate-900">
                      <div>{item.name}</div>
                      {item.itemId && (
                        <div className="font-mono text-xs text-slate-400">{item.itemId}</div>
                      )}
                    </td>
                    <td className="px-5 py-3">{item.orderedQuantity}</td>
                    <td className="px-5 py-3">{invoicedQty}</td>
                    <td className="px-5 py-3 font-medium">{remainingQty}</td>
                    <td className="px-5 py-3">{formatMoney(item.unitPrice, po.currency)}</td>
                    <td className="px-5 py-3 font-medium">
                      {formatMoney(
                        item.totalPrice ?? item.orderedQuantity * item.unitPrice,
                        po.currency
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Linked Invoices */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Linked Invoices ({linkedInvoices.length})
          </h2>
        </div>
        <div className="divide-y divide-slate-200">
          {linkedInvoices.length === 0 && (
            <p className="px-5 py-6 text-sm text-slate-500">
              No invoices have been matched to this Purchase Order yet.
            </p>
          )}
          {linkedInvoices.map((inv) => (
            <Link
              key={inv._id}
              href={`/invoice/${inv._id}`}
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 hover:bg-slate-50"
            >
              <div>
                <div className="font-medium text-slate-900">
                  {inv.invoiceNumber || "Unnamed Invoice"}
                </div>
                <div className="text-xs text-slate-500">{inv.decisionExplanation}</div>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-medium text-slate-900">
                  {formatMoney(inv.totalAmount, inv.currency || po.currency)}
                </span>
                <StatusBadge status={inv.decision} />
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Expandable Raw Extracted Text & JSON */}
      {(po.extractedText || po.extractedJson) && (
        <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
          {po.extractedText && (
            <details>
              <summary className="cursor-pointer text-sm font-medium text-blue-600">
                View Extracted Document Text ({po.sourceFileName || "source"})
              </summary>
              <pre className="mt-3 max-h-80 overflow-auto rounded-md bg-slate-50 p-4 text-xs text-slate-800 whitespace-pre-wrap">
                {po.extractedText}
              </pre>
            </details>
          )}
          {po.extractedJson !== null && po.extractedJson !== undefined && (
            <details>
              <summary className="cursor-pointer text-sm font-medium text-blue-600">
                View Structured JSON
              </summary>
              <pre className="mt-3 max-h-80 overflow-auto rounded-md bg-slate-900 p-4 text-xs text-slate-100">
                {JSON.stringify(po.extractedJson, null, 2)}
              </pre>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
