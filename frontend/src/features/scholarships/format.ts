import {
  AWARD_PERIOD_SUFFIX,
  type AwardFrequency,
  type ScholarshipApplicationStatus,
  type ScholarshipStatus,
} from "../../types/scholarship";

/** "₹1,50,000" — Indian digit grouping for INR, whole units. An unknown
 * currency code falls back to "XYZ 150,000" rather than throwing. */
export function formatAmount(amount: string | null, currency: string | null): string | null {
  if (amount === null || currency === null) return null;
  const value = Number(amount);
  if (!Number.isFinite(value)) return null;
  const fractionDigits = Number.isInteger(value) ? 0 : 2;
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(value);
  } catch {
    return `${currency} ${value.toLocaleString()}`;
  }
}

/** Up to two decimals, trailing zeros dropped: 1.5, 1.25, 2. */
function trimDecimals(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * The amount as a candidate reads it, for the public scholarship pages.
 * INR in the Indian system — "₹1.5 lakhs" (₹1,50,000), "₹1 lakh",
 * "₹2.25 crores"; below a lakh the exact figure ("₹50,000"). Other
 * currencies keep the exact `formatAmount` figure. Display only: the
 * stored value is never rounded or changed.
 */
export function formatAmountCompact(amount: string | null, currency: string | null): string | null {
  if (amount === null || currency === null) return null;
  const value = Number(amount);
  if (!Number.isFinite(value)) return null;
  if (currency !== "INR" || Math.abs(value) < 100_000) return formatAmount(amount, currency);
  const [unit, size] = Math.abs(value) >= 10_000_000 ? ["crore", 10_000_000] : ["lakh", 100_000];
  const scaled = trimDecimals(value / size);
  return `₹${scaled} ${unit}${scaled === "1" ? "" : "s"}`;
}

/** The award period after the amount ("per year"); null when not set. */
export function awardPeriod(frequency: AwardFrequency | null): string | null {
  return frequency ? AWARD_PERIOD_SUFFIX[frequency] : null;
}

/** "Up to ₹1,50,000 per year" — the maximum is per award period. With
 * `compact` (the public pages) the amount reads "₹1.5 lakhs". */
export function awardLine(
  s: {
    max_amount: string | null;
    currency: string | null;
    award_frequency: AwardFrequency | null;
  },
  { compact = false }: { compact?: boolean } = {},
): string | null {
  const amount = (compact ? formatAmountCompact : formatAmount)(s.max_amount, s.currency);
  if (!amount) return null;
  const period = awardPeriod(s.award_frequency);
  return period ? `Up to ${amount} ${period}` : `Up to ${amount}`;
}

export function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** The application window in words. Both dates are optional: no opening
 * date means applications open as soon as it is published, no closing date
 * means they stay open until HR closes it. */
export function applicationWindow(opensAt: string | null, closesAt: string | null): string {
  if (opensAt && closesAt) return `${formatDate(opensAt)} – ${formatDate(closesAt)}`;
  if (closesAt) return `Open now until ${formatDate(closesAt)}`;
  if (opensAt) return `From ${formatDate(opensAt)}, no closing date`;
  return "Open continuously, no fixed dates";
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** `<input type="date">` value (local calendar date) for an ISO instant. */
export function toDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Applications open from the start of the opening date (local time). */
export function openingInstant(date: string): string | null {
  if (!date) return null;
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}

/** Applications close at the end of the closing date (local time), so the
 * closing date itself is still a day to apply. */
export function closingInstant(date: string): string | null {
  if (!date) return null;
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 0).toISOString();
}

export const SCHOLARSHIP_STATUS_BADGE: Record<ScholarshipStatus, string> = {
  DRAFT: "badge-inactive",
  PUBLISHED: "badge-active",
  CLOSED: "badge-warn",
  ARCHIVED: "badge-inactive",
};

export const APPLICATION_STATUS_BADGE: Record<ScholarshipApplicationStatus, string> = {
  SUBMITTED: "badge-info",
  UNDER_REVIEW: "badge-accent",
  SHORTLISTED: "badge-warn",
  SELECTED: "badge-active",
  NOT_SELECTED: "badge-danger",
};

/** Mirrors backend app/workflows/scholarship_workflow.py — UX only, the
 * server enforces every transition. */
export const SCHOLARSHIP_TRANSITIONS: Record<ScholarshipStatus, ScholarshipStatus[]> = {
  DRAFT: ["PUBLISHED", "ARCHIVED"],
  PUBLISHED: ["CLOSED"],
  CLOSED: ["PUBLISHED", "ARCHIVED"],
  ARCHIVED: [],
};

export const APPLICATION_TRANSITIONS: Record<ScholarshipApplicationStatus, ScholarshipApplicationStatus[]> = {
  SUBMITTED: ["UNDER_REVIEW", "NOT_SELECTED"],
  UNDER_REVIEW: ["SHORTLISTED", "NOT_SELECTED"],
  SHORTLISTED: ["SELECTED", "NOT_SELECTED", "UNDER_REVIEW"],
  SELECTED: ["UNDER_REVIEW"],
  NOT_SELECTED: ["UNDER_REVIEW"],
};

export const MANAGE_ROLES = ["ORG_ADMIN", "RECRUITER"];
/** May permanently delete an application, and see deleted ones. */
export const PURGE_ROLES = ["ORG_ADMIN"];
