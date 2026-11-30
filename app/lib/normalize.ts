import crypto from "node:crypto";

/**
 * Normalizes vendor/item names for reliable matching across formatting differences.
 */
export function normalizeText(value?: string | null): string {
  if (!value) return "";
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(pvt|private|ltd|limited|llc|inc|corp|corporation|co|company)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeCode(value?: string | null): string {
  if (!value) return "";
  return value.trim().toUpperCase().replace(/\s+/g, "");
}

export function tokenOverlapScore(a?: string | null, b?: string | null): number {
  const normA = normalizeText(a);
  const normB = normalizeText(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) return 0.9;

  const setA = new Set(normA.split(" ").filter(Boolean));
  const setB = new Set(normB.split(" ").filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection++;
  }
  const union = new Set([...setA, ...setB]).size;
  return union === 0 ? 0 : intersection / union;
}

export function sha256Buffer(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function sha256String(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

export function computeContentFingerprint(params: {
  vendorName?: string | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  totalMinor?: number;
  items?: Array<{ name?: string | null; quantity?: number | null; unitPrice?: number | null }>;
}): string {
  const vendor = normalizeText(params.vendorName);
  const invNum = normalizeCode(params.invoiceNumber);
  const dateStr = params.invoiceDate ? String(params.invoiceDate).slice(0, 10) : "";
  const total = String(params.totalMinor ?? 0);
  const itemsSig = (params.items || [])
    .map((it) => `${normalizeText(it.name)}:${it.quantity ?? 0}:${it.unitPrice ?? 0}`)
    .sort()
    .join("|");

  return sha256String([vendor, invNum, dateStr, total, itemsSig].join("::"));
}
