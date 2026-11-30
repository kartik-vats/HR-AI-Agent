"use client";

import { useEffect, useState } from "react";

export default function SettingsPage() {
  const [tolerance, setTolerance] = useState("2");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch("/api/settings", { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || "Failed to load settings");
        setTolerance(String(data.settings.amountTolerancePercent ?? 2));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load settings");
      } finally {
        setLoading(false);
      }
    }
    load();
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
        body: JSON.stringify({ amountTolerancePercent: Number(tolerance) }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed to save settings");
      setTolerance(String(data.settings.amountTolerancePercent));
      setMessage(
        `Saved! Minor price & line amount tolerance is now ${data.settings.amountTolerancePercent}%.`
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
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Validation Settings
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Configure deterministic financial rules used during invoice matching and decision generation.
        </p>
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

      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-lg border border-slate-200 bg-white p-6"
      >
        <div>
          <label className="block text-sm font-medium text-slate-900">
            Amount &amp; Unit Price Tolerance (%)
          </label>
          <p className="mt-1 text-xs text-slate-500">
            Default is 2%. Differences within this percentage (for example, ₹10,100 vs ₹10,000 = 1%) are approved with a recorded tolerance note. Larger variances are flagged for manual review.
          </p>
          <div className="mt-3 flex items-center gap-3">
            <input
              type="number"
              min="0"
              max="100"
              step="0.1"
              disabled={loading}
              value={tolerance}
              onChange={(e) => setTolerance(e.target.value)}
              className="w-36 rounded-md border border-slate-300 px-3 py-2 text-sm font-medium"
            />
            <span className="text-sm text-slate-600">%</span>
          </div>
        </div>

        <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          <strong>Strict PO Cap Policy:</strong> Tolerance applies only to unit price and line-item amount comparisons when sufficient PO balance remains. Cumulative over-invoicing beyond a PO&apos;s total amount is always rejected regardless of tolerance.
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={loading || saving}
            className="rounded-md bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Settings"}
          </button>
        </div>
      </form>
    </div>
  );
}
