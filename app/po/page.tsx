"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { StatusBadge } from "../components/StatusBadge";
import { formatMoney } from "../lib/money";

interface POItemRow {
  itemId?: string | null;
  name: string;
  orderedQuantity: number;
  invoicedQuantity?: number;
  unitPrice: number;
  totalPrice?: number;
}

interface PurchaseOrderRow {
  _id: string;
  poNumber: string;
  vendorId?: string | null;
  vendorName: string;
  poDate?: string | null;
  currency: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  invoicedAmount: number;
  remainingAmount: number;
  status: "Open" | "Partially Invoiced" | "Fully Invoiced";
  items: POItemRow[];
  linkedInvoices?: Array<{
    _id: string;
    invoiceNumber: string | null;
    totalAmount: number;
    decision: string;
  }>;
  isSyntheticDemo?: boolean;
}

export default function PurchaseOrdersPage() {
  const [pos, setPos] = useState<PurchaseOrderRow[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Manual PO creation state
  const [poNumber, setPoNumber] = useState("");
  const [vendorName, setVendorName] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [poDate, setPoDate] = useState(new Date().toISOString().slice(0, 10));
  const [currency, setCurrency] = useState("INR");
  const [taxAmount, setTaxAmount] = useState("0");
  const [items, setItems] = useState([
    { itemId: "ITEM-01", name: "", orderedQuantity: 1, unitPrice: 0 },
  ]);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadPOs = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const params = new URLSearchParams();
        if (search.trim()) params.set("search", search.trim());
        if (statusFilter !== "all") params.set("status", statusFilter);
        const res = await fetch(`/api/po?${params.toString()}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Failed to fetch POs");
        if (active) setPos(data.purchaseOrders || []);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to fetch POs");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [search, statusFilter, refreshKey]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    setUploading(true);
    setError(null);
    setMessage(null);
    try {
      const formData = new FormData();
      for (const file of files) {
        formData.append("files", file);
      }
      const res = await fetch("/api/po/extract", {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        const firstErr = data.results?.find((r: { error?: string }) => r.error)?.error;
        throw new Error(firstErr || data.error || "Failed to extract purchase orders");
      }

      const succeeded = (data.results || []).filter((r: { success: boolean }) => r.success);
      const failed = (data.results || []).filter((r: { success: boolean }) => !r.success);
      const countCreated = succeeded.reduce(
        (sum: number, r: { purchaseOrders?: unknown[] }) => sum + (r.purchaseOrders?.length || 0),
        0
      );

      setMessage(
        `Imported ${countCreated} purchase order(s) from ${succeeded.length} file(s).` +
          (failed.length > 0
            ? ` Failed: ${failed.map((f: { fileName: string; error?: string }) => `${f.fileName} (${f.error})`).join("; ")}`
            : "")
      );
      await loadPOs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "PO upload failed");
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);

    const subtotal = items.reduce(
      (s, it) => s + Number(it.orderedQuantity || 0) * Number(it.unitPrice || 0),
      0
    );
    const tax = Number(taxAmount || 0);
    const totalAmount = Number((subtotal + tax).toFixed(2));

    try {
      const res = await fetch("/api/po", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          poNumber,
          vendorName,
          vendorId: vendorId || null,
          poDate: poDate || null,
          currency,
          items,
          subtotal,
          taxAmount: tax,
          totalAmount,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to create PO");
      setShowAddForm(false);
      setPoNumber("");
      setVendorName("");
      setVendorId("");
      setTaxAmount("0");
      setItems([{ itemId: "ITEM-01", name: "", orderedQuantity: 1, unitPrice: 0 }]);
      setMessage(`Created Purchase Order ${poNumber}.`);
      await loadPOs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create PO");
    }
  };

  const handleDeletePO = async (id: string, num: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/po/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to delete PO");
      setMessage(`Deleted PO ${num}.`);
      await loadPOs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete PO");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Purchase Orders
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Upload PO documents (PDF, DOCX, PNG/JPG, CSV, XLSX) or manage procurement records manually.
          </p>
        </div>

        <button
          onClick={() => setShowAddForm((v) => !v)}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          {showAddForm ? "Close Manual Form" : "+ Add PO Manually"}
        </button>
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

      {/* Upload Box */}
      <div className="rounded-lg border-2 border-dashed border-slate-300 bg-white p-6 text-center">
        <p className="text-sm font-medium text-slate-800">
          Upload One or Multiple Purchase Orders
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Supported formats: PDF (machine-readable or scanned), DOCX, PNG, JPG, JPEG, CSV, XLSX
        </p>
        <label className="mt-4 inline-block cursor-pointer rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
          {uploading ? "Extracting & Saving POs..." : "Select PO Files"}
          <input
            type="file"
            multiple
            accept=".pdf,.docx,.png,.jpg,.jpeg,.csv,.xlsx,.xls"
            disabled={uploading}
            onChange={handleFileUpload}
            className="hidden"
          />
        </label>
      </div>

      {/* Manual Add PO Form */}
      {showAddForm && (
        <form
          onSubmit={handleCreateManual}
          className="space-y-4 rounded-lg border border-slate-200 bg-white p-5"
        >
          <h2 className="text-base font-semibold text-slate-900">Create Purchase Order</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="block text-xs font-medium text-slate-700">PO Number *</label>
              <input
                type="text"
                required
                value={poNumber}
                onChange={(e) => setPoNumber(e.target.value)}
                placeholder="PO-2026-500"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Vendor Name *</label>
              <input
                type="text"
                required
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                placeholder="Apex Industrial Supplies"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Vendor ID</label>
              <input
                type="text"
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
                placeholder="VND-101"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">PO Date</label>
              <input
                type="date"
                value={poDate}
                onChange={(e) => setPoDate(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Currency</label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase text-slate-500">Line Items</span>
              <button
                type="button"
                onClick={() =>
                  setItems([
                    ...items,
                    {
                      itemId: `ITEM-0${items.length + 1}`,
                      name: "",
                      orderedQuantity: 1,
                      unitPrice: 0,
                    },
                  ])
                }
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                + Add Line Item
              </button>
            </div>

            {items.map((item, idx) => (
              <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <input
                  type="text"
                  placeholder="Item ID"
                  value={item.itemId}
                  onChange={(e) => {
                    const next = [...items];
                    next[idx].itemId = e.target.value;
                    setItems(next);
                  }}
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm sm:col-span-2"
                />
                <input
                  type="text"
                  required
                  placeholder="Item Name / Description *"
                  value={item.name}
                  onChange={(e) => {
                    const next = [...items];
                    next[idx].name = e.target.value;
                    setItems(next);
                  }}
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm sm:col-span-5"
                />
                <input
                  type="number"
                  required
                  min="0"
                  step="any"
                  placeholder="Qty"
                  value={item.orderedQuantity}
                  onChange={(e) => {
                    const next = [...items];
                    next[idx].orderedQuantity = Number(e.target.value);
                    setItems(next);
                  }}
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm sm:col-span-2"
                />
                <input
                  type="number"
                  required
                  min="0"
                  step="any"
                  placeholder="Unit Price"
                  value={item.unitPrice}
                  onChange={(e) => {
                    const next = [...items];
                    next[idx].unitPrice = Number(e.target.value);
                    setItems(next);
                  }}
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm sm:col-span-2"
                />
                {items.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setItems(items.filter((_, i) => i !== idx))}
                    className="rounded-md border border-rose-200 px-2 py-1.5 text-xs text-rose-700 hover:bg-rose-50 sm:col-span-1"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-4">
            <div className="flex items-center gap-3">
              <label className="text-xs font-medium text-slate-700">Tax Amount:</label>
              <input
                type="number"
                min="0"
                step="any"
                value={taxAmount}
                onChange={(e) => setTaxAmount(e.target.value)}
                className="w-32 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>
            <button
              type="submit"
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Save Purchase Order
            </button>
          </div>
        </form>
      )}

      {/* Search and Status Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search PO number or vendor..."
            className="w-64 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="all">All PO Statuses</option>
            <option value="Open">Open</option>
            <option value="Partially Invoiced">Partially Invoiced</option>
            <option value="Fully Invoiced">Fully Invoiced</option>
          </select>
        </div>
        <span className="text-sm text-slate-500">{pos.length} purchase orders</span>
      </div>

      {/* Purchase Orders Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-5 py-3">PO Number</th>
              <th className="px-5 py-3">Vendor</th>
              <th className="px-5 py-3">Total Amount</th>
              <th className="px-5 py-3">Invoiced</th>
              <th className="px-5 py-3">Remaining</th>
              <th className="px-5 py-3">Status</th>
              <th className="px-5 py-3">Linked Invoices</th>
              <th className="px-5 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {!loading && pos.length === 0 && (
              <tr>
                <td colSpan={8} className="px-5 py-8 text-center text-slate-500">
                  No purchase orders found. Upload a PO document, add one manually, or load demo data.
                </td>
              </tr>
            )}
            {pos.map((po) => (
              <tr key={po._id} className="hover:bg-slate-50">
                <td className="px-5 py-3 font-medium text-slate-900">
                  <Link href={`/po/${po._id}`} className="text-blue-600 hover:underline">
                    {po.poNumber}
                  </Link>
                  {po.isSyntheticDemo && (
                    <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                      Synthetic
                    </span>
                  )}
                </td>
                <td className="px-5 py-3 text-slate-700">
                  <div>{po.vendorName}</div>
                  {po.vendorId && (
                    <div className="font-mono text-xs text-slate-400">{po.vendorId}</div>
                  )}
                </td>
                <td className="px-5 py-3 font-medium text-slate-900">
                  {formatMoney(po.totalAmount, po.currency)}
                </td>
                <td className="px-5 py-3 text-slate-700">
                  {formatMoney(po.invoicedAmount, po.currency)}
                </td>
                <td className="px-5 py-3 font-semibold text-slate-900">
                  {formatMoney(po.remainingAmount, po.currency)}
                </td>
                <td className="px-5 py-3">
                  <StatusBadge status={po.status} />
                </td>
                <td className="px-5 py-3 text-slate-600">
                  {po.linkedInvoices?.length || 0}
                </td>
                <td className="px-5 py-3 text-right space-x-2">
                  <Link
                    href={`/po/${po._id}`}
                    className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    View / Edit
                  </Link>
                  <button
                    onClick={() => handleDeletePO(po._id, po.poNumber)}
                    className="rounded-md border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
