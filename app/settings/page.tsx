"use client";

import { useEffect, useState } from "react";

export default function SettingsPage() {
  const [tolerance, setTolerance] = useState("2");
  const [ocrThreshold, setOcrThreshold] = useState("80");
  const [requireVendorApproval, setRequireVendorApproval] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch("/api/settings", { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Failed to load settings");
        if (!active) return;
        setTolerance(String(data.settings.amountTolerancePercent ?? 2));
        setOcrThreshold(String(data.settings.ocrConfidenceThreshold ?? 80));
        setRequireVendorApproval(Boolean(data.settings.requireVendorApproval));
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load settings");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amountTolerancePercent: Number(tolerance),
          ocrConfidenceThreshold: Number(ocrThreshold),
          requireVendorApproval,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to save settings");
      setTolerance(String(data.settings.amountTolerancePercent));
      setOcrThreshold(String(data.settings.ocrConfidenceThreshold));
      setRequireVendorApproval(Boolean(data.settings.requireVendorApproval));
      setMessage(
        `Saved! Tolerance: ${data.settings.amountTolerancePercent}%, Tesseract OCR threshold: ${data.settings.ocrConfidenceThreshold}%.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-[#FAFAFA]">
          Validation &amp; OCR Settings
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-[#A3A3A3]">
          Configure deterministic validation tolerances and Tesseract OCR confidence thresholds.
        </p>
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

      <form onSubmit={handleSave} className="app-card space-y-5 p-6">
        <div>
          <label className="block text-sm font-medium">
            Amount &amp; Unit Price Tolerance (%)
          </label>
          <p className="mt-1 text-xs text-slate-500 dark:text-[#A3A3A3]">
            Default 2%. Differences within this percentage are approved with an audit note; larger variances trigger Needs Review.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <input
              type="number"
              min="0"
              max="100"
              step="0.1"
              disabled={loading}
              value={tolerance}
              onChange={(e) => setTolerance(e.target.value)}
              className="app-input w-32 px-3 py-2 text-sm font-medium"
            />
            <span className="text-sm text-slate-500 dark:text-[#A3A3A3]">%</span>
          </div>
        </div>

        <div className="border-t border-slate-200 dark:border-[#383838] pt-4">
          <label className="block text-sm font-medium">
            Tesseract OCR Confidence Threshold (%)
          </label>
          <p className="mt-1 text-xs text-slate-500 dark:text-[#A3A3A3]">
            Initial threshold is 80%. When Tesseract OCR fallback is used, overall or critical-field word confidence below this threshold marks the invoice as Needs Review.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <input
              type="number"
              min="0"
              max="100"
              step="1"
              disabled={loading}
              value={ocrThreshold}
              onChange={(e) => setOcrThreshold(e.target.value)}
              className="app-input w-32 px-3 py-2 text-sm font-medium"
            />
            <span className="text-sm text-slate-500 dark:text-[#A3A3A3]">%</span>
          </div>
        </div>

        <div className="border-t border-slate-200 dark:border-[#383838] pt-4">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              disabled={loading}
              checked={requireVendorApproval}
              onChange={(e) => setRequireVendorApproval(e.target.checked)}
              className="mt-1 h-4 w-4 rounded"
            />
            <div>
              <span className="block text-sm font-medium">
                Require Pre-Approved Vendors
              </span>
              <span className="block text-xs text-slate-500 dark:text-[#A3A3A3]">
                When disabled, invoices from unregistered vendors are allowed (explicitly unapproved/blacklisted vendors are still rejected, and PO vendor mismatch checks always remain active).
              </span>
            </div>
          </label>
        </div>

        <div className="rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3.5 text-xs text-amber-900 dark:text-amber-200">
          <strong>Strict PO Cap Policy:</strong> Tolerance applies only to unit price and line-item checks when PO balance remains. Cumulative over-invoicing beyond a PO&apos;s limit is always rejected.
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={loading || saving}
            className="app-btn-primary rounded-md px-5 py-2 text-sm font-medium disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Settings"}
          </button>
        </div>
      </form>
    </div>
  );
}
