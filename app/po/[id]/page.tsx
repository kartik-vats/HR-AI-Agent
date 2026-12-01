"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { StatusBadge } from "../../components/StatusBadge";
import { useCurrency } from "../../components/CurrencyProvider";
import { formatMoney } from "../../lib/money";

interface POItem {
  itemId?: string | null;
  name: string;
  description?: string | null;
  orderedQuantity: number;
  deliveredQuantity?: number | null;
  invoicedQuantity?: number;
  unitPrice: number;
  totalPrice?: number | null;
}

interface PurchaseOrderDetail {
  _id: string;
  poNumber: string;
  vendorId?: string | null;
  vendorName: string;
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
  totalAmount: number | null;
  currency: string | null;
  decision: string;
  decisionExplanation: string;
}

export default function PurchaseOrderDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params.id;
  const { currency: displayCurrency, formatAny } = useCurrency();

  const [po, setPo] = useState<PurchaseOrderDetail | null>(null);
  const [linkedInvoices, setLinkedInvoices] = useState<LinkedInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [editVendorName, setEditVendorName] = useState("");
  const [editVendorId, setEditVendorId] = useState("");
  const [editTotalAmount, setEditTotalAmount] = useState("");
  const [editTaxAmount, setEditTaxAmount] = useState("");

  const loadDetail = useCallback(() => setRefreshKey((k) => k + 1), []);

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
      loadDetail();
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

  if (loading) return <p className="text-sm text-slate-600 dark:text-[#A3A3A3]">Loading Purchase Order...</p>;
  if (!po) {
    return (
      <div className="space-y-3">
        <Link href="/po" className="app-link text-sm font-medium">
          ← Back to Purchase Orders
        </Link>
        <p className="text-sm text-rose-700 dark:text-rose-400">{error || "Purchase Order not found."}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/po" className="app-link text-sm font-medium">
            ← Back to Purchase Orders
          </Link>
          <div className="mt-2 flex items-center gap-3">
            <h1 className="text-2xl font-bold">{po.poNumber}</h1>
            <StatusBadge status={po.status} />
          </div>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#A3A3A3]">
            Vendor: <span className="font-medium">{po.vendorName}</span>
            {po.vendorId ? ` (${po.vendorId})` : ""} · Original Currency: {po.currency}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setEditing((v) => !v)}
            className="app-card px-3.5 py-2 text-sm font-medium"
          >
            {editing ? "Cancel Edit" : "Edit PO"}
          </button>
          <button
            onClick={handleDelete}
            className="rounded-md border border-rose-200 dark:border-rose-800 px-3.5 py-2 text-sm font-medium text-rose-700 dark:text-rose-300"
          >
            Delete PO
          </button>
        </div>
      </div>

      {message && (
        <div className="rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-800 dark:text-rose-200">
          {error}
        </div>
      )}

      {editing && (
        <form onSubmit={handleSaveEdit} className="app-card grid grid-cols-1 gap-4 p-5 sm:grid-cols-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
              Vendor Name
            </label>
            <input
              type="text"
              required
              value={editVendorName}
              onChange={(e) => setEditVendorName(e.target.value)}
              className="app-input mt-1 w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
              Vendor ID
            </label>
            <input
              type="text"
              value={editVendorId}
              onChange={(e) => setEditVendorId(e.target.value)}
              className="app-input mt-1 w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
              Tax Amount
            </label>
            <input
              type="number"
              step="any"
              value={editTaxAmount}
              onChange={(e) => setEditTaxAmount(e.target.value)}
              className="app-input mt-1 w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
              Total Amount
            </label>
            <input
              type="number"
              step="any"
              value={editTotalAmount}
              onChange={(e) => setEditTotalAmount(e.target.value)}
              className="app-input mt-1 w-full px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-4 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="app-btn-primary rounded-md px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <div className="app-card p-4">
          <p className="text-xs font-medium uppercase text-slate-500 dark:text-[#A3A3A3]">
            Subtotal / Tax
          </p>
          <p className="mt-1 text-base font-semibold">
            {formatMoney(po.subtotal, po.currency)} / {formatMoney(po.taxAmount, po.currency)}
          </p>
        </div>
        <div className="app-card p-4">
          <p className="text-xs font-medium uppercase text-slate-500 dark:text-[#A3A3A3]">
            PO Total
          </p>
          <p className="mt-1 text-xl font-bold">{formatMoney(po.totalAmount, po.currency)}</p>
          {po.currency !== displayCurrency && (
            <p className="text-xs text-slate-500 dark:text-[#A3A3A3]">
              ≈ {formatAny(po.totalAmount, po.currency)}
            </p>
          )}
        </div>
        <div className="app-card p-4">
          <p className="text-xs font-medium uppercase text-slate-500 dark:text-[#A3A3A3]">
            Already Invoiced
          </p>
          <p className="mt-1 text-xl font-bold text-amber-700 dark:text-[#FDBA74]">
            {formatMoney(po.invoicedAmount, po.currency)}
          </p>
        </div>
        <div className="app-card p-4">
          <p className="text-xs font-medium uppercase text-slate-500 dark:text-[#A3A3A3]">
            Remaining Balance
          </p>
          <p className="mt-1 text-xl font-bold text-emerald-700 dark:text-emerald-400">
            {formatMoney(po.remainingAmount, po.currency)}
          </p>
        </div>
      </div>

      <section className="app-card overflow-hidden">
        <div className="border-b border-slate-200 dark:border-[#383838] px-5 py-4">
          <h2 className="text-base font-semibold">Line Items</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="app-subtle text-xs uppercase text-slate-500 dark:text-[#A3A3A3]">
              <tr>
                <th className="px-5 py-3">Item</th>
                <th className="px-5 py-3">Ordered</th>
                <th className="px-5 py-3">Delivered</th>
                <th className="px-5 py-3">Invoiced</th>
                <th className="px-5 py-3">Remaining Qty</th>
                <th className="px-5 py-3">Unit Price</th>
                <th className="px-5 py-3">Total Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
              {po.items.map((item, idx) => {
                const invoicedQty = item.invoicedQuantity || 0;
                const remainingQty = Math.max(0, item.orderedQuantity - invoicedQty);
                return (
                  <tr key={idx}>
                    <td className="px-5 py-3 font-medium">
                      <div>{item.name}</div>
                      {item.itemId && (
                        <div className="font-mono text-xs text-slate-500 dark:text-[#A3A3A3]">
                          {item.itemId}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3">{item.orderedQuantity}</td>
                    <td className="px-5 py-3">
                      {item.deliveredQuantity !== null && item.deliveredQuantity !== undefined
                        ? item.deliveredQuantity
                        : "N/A"}
                    </td>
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

      <section className="app-card overflow-hidden">
        <div className="border-b border-slate-200 dark:border-[#383838] px-5 py-4">
          <h2 className="text-base font-semibold">Linked Invoices ({linkedInvoices.length})</h2>
        </div>
        <div className="divide-y divide-slate-200 dark:divide-[#383838]">
          {linkedInvoices.length === 0 && (
            <p className="px-5 py-6 text-sm text-slate-500 dark:text-[#A3A3A3]">
              No invoices matched to this Purchase Order yet.
            </p>
          )}
          {linkedInvoices.map((inv) => (
            <Link
              key={inv._id}
              href={`/invoice/${inv._id}`}
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-[#1f1f1f]"
            >
              <div>
                <div className="font-medium">{inv.invoiceNumber || "Unnamed Invoice"}</div>
                <div className="text-xs text-slate-500 dark:text-[#A3A3A3]">
                  {inv.decisionExplanation}
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-medium">
                  {formatMoney(inv.totalAmount, inv.currency || po.currency)}
                </span>
                <StatusBadge status={inv.decision} />
              </div>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
