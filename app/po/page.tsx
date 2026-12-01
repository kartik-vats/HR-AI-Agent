"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { StatusBadge } from "../components/StatusBadge";
import { useCurrency } from "../components/CurrencyProvider";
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
  const { currency: displayCurrency, formatAny } = useCurrency();
  const [pos, setPos] = useState<PurchaseOrderRow[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [poNumber, setPoNumber] = useState("");
  const [vendorName, setVendorName] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [poDate, setPoDate] = useState(new Date().toISOString().slice(0, 10));
  const [currency, setCurrency] = useState("INR");
  const [taxAmount, setTaxAmount] = useState("0");
  const [items, setItems] = useState([
    { itemId: "ITEM-01", name: "", orderedQuantity: 1, unitPrice: 0 },
  ]);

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
      const countCreated = succeeded.reduce(
        (sum: number, r: { purchaseOrders?: unknown[] }) => sum + (r.purchaseOrders?.length || 0),
        0
      );

      setMessage(`Imported ${countCreated} purchase order(s) from ${succeeded.length} file(s).`);
      loadPOs();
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
      loadPOs();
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
      loadPOs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete PO");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-[#FAFAFA]">
            Purchase Orders
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-[#A3A3A3]">
            Upload PO documents (PDF, DOCX, PNG/JPG, CSV, XLSX) or manage procurement records. Display currency: {displayCurrency}.
          </p>
        </div>

        <button
          onClick={() => setShowAddForm((v) => !v)}
          className="rounded-md bg-slate-900 dark:bg-[#383838] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
        >
          {showAddForm ? "Close Manual Form" : "+ Add PO Manually"}
        </button>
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

      <div className="app-card border-2 border-dashed p-6 text-center">
        <p className="text-sm font-medium">Upload One or Multiple Purchase Orders</p>
        <p className="mt-1 text-xs text-slate-500 dark:text-[#A3A3A3]">
          Supported formats: PDF, DOCX, PNG, JPG, JPEG, CSV, XLSX
        </p>
        <label className="app-btn-primary mt-4 inline-block cursor-pointer rounded-md px-4 py-2 text-sm font-medium">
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

      {showAddForm && (
        <form onSubmit={handleCreateManual} className="app-card space-y-4 p-5">
          <h2 className="text-base font-semibold">Create Purchase Order</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                PO Number *
              </label>
              <input
                type="text"
                required
                value={poNumber}
                onChange={(e) => setPoNumber(e.target.value)}
                placeholder="PO-2026-500"
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Vendor Name *
              </label>
              <input
                type="text"
                required
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                placeholder="Apex Industrial Supplies"
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Vendor ID
              </label>
              <input
                type="text"
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
                placeholder="VND-101"
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                PO Date
              </label>
              <input
                type="date"
                value={poDate}
                onChange={(e) => setPoDate(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
                Currency
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="app-input mt-1 w-full px-3 py-2 text-sm"
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
                <option value="AED">AED (د.إ)</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase text-slate-500 dark:text-[#A3A3A3]">
                Line Items
              </span>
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
                className="app-link text-xs font-medium"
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
                  className="app-input px-2.5 py-1.5 text-sm sm:col-span-2"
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
                  className="app-input px-2.5 py-1.5 text-sm sm:col-span-5"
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
                  className="app-input px-2.5 py-1.5 text-sm sm:col-span-2"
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
                  className="app-input px-2.5 py-1.5 text-sm sm:col-span-2"
                />
                {items.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setItems(items.filter((_, i) => i !== idx))}
                    className="rounded-md border border-rose-200 dark:border-rose-800 px-2 py-1.5 text-xs text-rose-700 dark:text-rose-300 sm:col-span-1"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 dark:border-[#383838] pt-4">
            <div className="flex items-center gap-3">
              <label className="text-xs font-medium">Tax Amount:</label>
              <input
                type="number"
                min="0"
                step="any"
                value={taxAmount}
                onChange={(e) => setTaxAmount(e.target.value)}
                className="app-input w-32 px-2.5 py-1.5 text-sm"
              />
            </div>
            <button type="submit" className="app-btn-primary rounded-md px-4 py-2 text-sm font-medium">
              Save Purchase Order
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search PO number or vendor..."
            className="app-input w-64 px-3 py-2 text-sm"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="app-input px-3 py-2 text-sm"
          >
            <option value="all">All PO Statuses</option>
            <option value="Open">Open</option>
            <option value="Partially Invoiced">Partially Invoiced</option>
            <option value="Fully Invoiced">Fully Invoiced</option>
          </select>
        </div>
        <span className="text-sm text-slate-500 dark:text-[#A3A3A3]">{pos.length} purchase orders</span>
      </div>

      <div className="app-card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="app-subtle text-xs uppercase text-slate-500 dark:text-[#A3A3A3]">
            <tr>
              <th className="px-5 py-3">PO Number</th>
              <th className="px-5 py-3">Vendor</th>
              <th className="px-5 py-3">Total ({displayCurrency})</th>
              <th className="px-5 py-3">Invoiced</th>
              <th className="px-5 py-3">Remaining</th>
              <th className="px-5 py-3">Status</th>
              <th className="px-5 py-3">Linked</th>
              <th className="px-5 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
            {!loading && pos.length === 0 && (
              <tr>
                <td colSpan={8} className="px-5 py-8 text-center text-slate-500 dark:text-[#A3A3A3]">
                  No purchase orders found.
                </td>
              </tr>
            )}
            {pos.map((po) => {
              const showOrig = po.currency !== displayCurrency;
              return (
                <tr key={po._id} className="hover:bg-slate-50 dark:hover:bg-[#1f1f1f]">
                  <td className="px-5 py-3 font-medium">
                    <Link href={`/po/${po._id}`} className="app-link">
                      {po.poNumber}
                    </Link>
                  </td>
                  <td className="px-5 py-3">
                    <div>{po.vendorName}</div>
                    {po.vendorId && (
                      <div className="font-mono text-xs text-slate-500 dark:text-[#A3A3A3]">
                        {po.vendorId}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3 font-medium">
                    {formatAny(po.totalAmount, po.currency)}
                    {showOrig && (
                      <div className="text-[11px] text-slate-500 dark:text-[#A3A3A3]">
                        Orig: {formatMoney(po.totalAmount, po.currency)}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3">{formatAny(po.invoicedAmount, po.currency)}</td>
                  <td className="px-5 py-3 font-semibold">{formatAny(po.remainingAmount, po.currency)}</td>
                  <td className="px-5 py-3">
                    <StatusBadge status={po.status} />
                  </td>
                  <td className="px-5 py-3">{po.linkedInvoices?.length || 0}</td>
                  <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                    <Link href={`/po/${po._id}`} className="app-card px-2.5 py-1.5 text-xs font-medium">
                      View / Edit
                    </Link>
                    <button
                      onClick={() => handleDeletePO(po._id, po.poNumber)}
                      className="rounded-md border border-rose-200 dark:border-rose-800 px-2.5 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
