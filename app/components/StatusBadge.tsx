import React from "react";

const DECISION_STYLES: Record<string, string> = {
  APPROVED: "bg-emerald-100 text-emerald-800 border-emerald-200",
  NEEDS_REVIEW: "bg-amber-100 text-amber-800 border-amber-200",
  REJECTED: "bg-rose-100 text-rose-800 border-rose-200",
  PENDING: "bg-slate-100 text-slate-700 border-slate-200",
  Open: "bg-blue-100 text-blue-800 border-blue-200",
  "Partially Invoiced": "bg-amber-100 text-amber-800 border-amber-200",
  "Fully Invoiced": "bg-emerald-100 text-emerald-800 border-emerald-200",
  Passed: "bg-emerald-100 text-emerald-800 border-emerald-200",
  Failed: "bg-rose-100 text-rose-800 border-rose-200",
  Warning: "bg-amber-100 text-amber-800 border-amber-200",
  "Not Applicable": "bg-slate-100 text-slate-600 border-slate-200",
  Approved: "bg-emerald-100 text-emerald-800 border-emerald-200",
  Unapproved: "bg-rose-100 text-rose-800 border-rose-200",
};

const LABELS: Record<string, string> = {
  APPROVED: "Approved",
  NEEDS_REVIEW: "Needs Review",
  REJECTED: "Rejected",
  PENDING: "Pending",
};

export function StatusBadge({ status }: { status: string }) {
  const cls =
    DECISION_STYLES[status] || "bg-slate-100 text-slate-700 border-slate-200";
  const label = LABELS[status] || status;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${cls}`}
    >
      {label}
    </span>
  );
}
