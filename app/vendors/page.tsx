"use client";

import { useEffect, useState, useCallback } from "react";
import { StatusBadge } from "../components/StatusBadge";

interface Vendor {
  _id: string;
  vendorId: string;
  vendorName: string;
  email: string | null;
  gstin: string | null;
  approved: boolean;
  isSyntheticDemo?: boolean;
  createdAt: string;
}

export default function VendorsPage() {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [vendorName, setVendorName] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [email, setEmail] = useState("");
  const [gstin, setGstin] = useState("");
  const [approved, setApproved] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadVendors = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const params = new URLSearchParams();
        if (search.trim()) params.set("search", search.trim());
        if (statusFilter !== "all") params.set("status", statusFilter);
        const res = await fetch(`/api/vendors?${params.toString()}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Failed to load vendors");
        if (active) setVendors(data.vendors || []);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load vendors");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [search, statusFilter, refreshKey]);

  const handleAddVendor = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/vendors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vendorName,
          vendorId: vendorId || undefined,
          email: email || null,
          gstin: gstin || null,
          approved,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to add vendor");
      setVendorName("");
      setVendorId("");
      setEmail("");
      setGstin("");
      setApproved(false);
      loadVendors();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add vendor");
    } finally {
      setSubmitting(false);
    }
  };

  const toggleApproval = async (v: Vendor) => {
    setError(null);
    try {
      const res = await fetch("/api/vendors", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: v._id, approved: !v.approved }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to update vendor");
      loadVendors();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update vendor");
    }
  };

  const deleteVendor = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/vendors?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to delete vendor");
      loadVendors();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete vendor");
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-[#FAFAFA]">
          Vendor Management
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#A3A3A3]">
          Manage approved and unapproved suppliers. Vendors are never auto-approved from uploaded documents.
        </p>
      </div>

      {error && (
        <div className="rounded-md border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-800 dark:text-rose-200">
          {error}
        </div>
      )}

      <form onSubmit={handleAddVendor} className="app-card p-5">
        <h2 className="mb-4 text-base font-semibold">Add Vendor</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
              Vendor Name *
            </label>
            <input
              type="text"
              required
              value={vendorName}
              onChange={(e) => setVendorName(e.target.value)}
              placeholder="e.g. Apex Industrial Supplies"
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
              placeholder="e.g. VND-101"
              className="app-input mt-1 w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
              Email
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="billing@vendor.com"
              className="app-input mt-1 w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-[#A3A3A3]">
              GSTIN / Tax ID
            </label>
            <input
              type="text"
              value={gstin}
              onChange={(e) => setGstin(e.target.value)}
              placeholder="Optional"
              className="app-input mt-1 w-full px-3 py-2 text-sm"
            />
          </div>
          <div className="flex flex-col justify-end gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={approved}
                onChange={(e) => setApproved(e.target.checked)}
                className="h-4 w-4 rounded"
              />
              Mark as Approved
            </label>
            <button
              type="submit"
              disabled={submitting}
              className="app-btn-primary rounded-md px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              {submitting ? "Adding..." : "Add Vendor"}
            </button>
          </div>
        </div>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search vendor name, ID, or email..."
            className="app-input w-64 px-3 py-2 text-sm"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="app-input px-3 py-2 text-sm"
          >
            <option value="all">All Statuses</option>
            <option value="approved">Approved Only</option>
            <option value="unapproved">Unapproved Only</option>
          </select>
        </div>
        <span className="text-sm text-slate-500 dark:text-[#A3A3A3]">{vendors.length} vendors</span>
      </div>

      <div className="app-card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="app-subtle text-xs uppercase text-slate-500 dark:text-[#A3A3A3]">
            <tr>
              <th className="px-5 py-3">Vendor ID</th>
              <th className="px-5 py-3">Vendor Name</th>
              <th className="px-5 py-3">Email</th>
              <th className="px-5 py-3">GSTIN</th>
              <th className="px-5 py-3">Status</th>
              <th className="px-5 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-[#383838]">
            {!loading && vendors.length === 0 && (
              <tr>
                <td colSpan={6} className="px-5 py-8 text-center text-slate-500 dark:text-[#A3A3A3]">
                  No vendors found.
                </td>
              </tr>
            )}
            {vendors.map((v) => (
              <tr key={v._id} className="hover:bg-slate-50 dark:hover:bg-[#1f1f1f]">
                <td className="px-5 py-3 font-mono text-xs">{v.vendorId}</td>
                <td className="px-5 py-3 font-medium">
                  {v.vendorName}
                  {v.isSyntheticDemo && (
                    <span className="app-subtle ml-2 rounded border px-1.5 py-0.5 text-[10px]">
                      Synthetic
                    </span>
                  )}
                </td>
                <td className="px-5 py-3 text-slate-600 dark:text-[#A3A3A3]">{v.email || "—"}</td>
                <td className="px-5 py-3 font-mono text-xs text-slate-600 dark:text-[#A3A3A3]">
                  {v.gstin || "—"}
                </td>
                <td className="px-5 py-3">
                  <StatusBadge status={v.approved ? "Approved" : "Unapproved"} />
                </td>
                <td className="px-5 py-3 text-right space-x-2">
                  <button
                    onClick={() => toggleApproval(v)}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                      v.approved
                        ? "border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300"
                        : "bg-emerald-600 text-white hover:bg-emerald-700"
                    }`}
                  >
                    {v.approved ? "Revoke Approval" : "Approve"}
                  </button>
                  <button
                    onClick={() => deleteVendor(v._id)}
                    className="rounded-md border border-rose-200 dark:border-rose-800 px-2.5 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300"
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
