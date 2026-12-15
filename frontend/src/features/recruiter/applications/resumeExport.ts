/**
 * Bulk resume download: what HR selected, turned into the request body of
 * `POST /applications/resume-export[/preview]` (docs/api.md, "Bulk resume
 * download"). Pure functions only — the page and the modal hold the state.
 */
import { toApiFilters, type ApplicationFilters } from "./applicationFilters";

/** Request body of the preview and the download. */
export type ResumeExportSelection =
  | { mode: "ids"; application_ids: string[] }
  | {
      mode: "filters";
      filters: Record<string, string>;
      timezone: string;
      exclude_application_ids?: string[];
    };

export interface ResumeExportPreview {
  matching_applications: number;
  resumes_available: number;
  resumes_missing: number;
  total_size_bytes: number;
  limits: { max_files: number; max_bytes: number };
  exceeds_file_limit: boolean;
  exceeds_size_limit: boolean;
  exceeds_limits: boolean;
  delivery: "single" | "zip" | "none";
}

/** The rows ticked in the list: individual IDs, or "every application
 * matching the filters" minus the ones unticked afterwards. */
export type RowSelection =
  | { kind: "ids"; ids: ReadonlySet<string> }
  | { kind: "all"; excluded: ReadonlySet<string> };

export const NO_SELECTION: RowSelection = { kind: "ids", ids: new Set() };

/** The most IDs one request may name (the server's own limit). */
export const MAX_SELECTED_IDS = 1000;

export type DatePreset = "today" | "yesterday" | "last7" | "last30";

export const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  today: "Today",
  yesterday: "Yesterday",
  last7: "Last 7 days",
  last30: "Last 30 days",
};

/** The browser's IANA timezone ("Asia/Kolkata"); UTC if it can't say. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** `YYYY-MM-DD` of a date in the browser's own calendar. */
export function localIsoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function daysBefore(today: Date, days: number): Date {
  const date = new Date(today);
  date.setDate(date.getDate() - days);
  return date;
}

/** The days a preset covers, both inclusive, in the browser's calendar. */
export function presetRange(preset: DatePreset, now: Date = new Date()): { from: string; to: string } {
  const today = localIsoDate(now);
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const yesterday = localIsoDate(daysBefore(now, 1));
      return { from: yesterday, to: yesterday };
    }
    case "last7":
      return { from: localIsoDate(daysBefore(now, 6)), to: today };
    case "last30":
      return { from: localIsoDate(daysBefore(now, 29)), to: today };
  }
}

/** The list's filters as export filters, without its date range. */
function filtersWithoutDates(filters: ApplicationFilters): Record<string, string> {
  return toApiFilters({ ...filters, appliedFrom: "", appliedTo: "" });
}

/** A date range (a preset or a custom range) on top of the list's other
 * filters, its days counted in the browser's timezone. */
export function dateRangeSelection(
  filters: ApplicationFilters,
  range: { from: string; to: string },
  timezone: string = browserTimeZone(),
): ResumeExportSelection {
  const dated = { ...filtersWithoutDates(filters) };
  if (range.from) dated.applied_from = range.from;
  if (range.to) dated.applied_to = range.to;
  return { mode: "filters", filters: dated, timezone };
}

/** Exactly what the list shows. The list counts its "Applied" dates in UTC,
 * so this does too — the download then matches the list's total. */
export function currentFiltersSelection(
  filters: ApplicationFilters,
  excluded: Iterable<string> = [],
): ResumeExportSelection {
  const exclude = [...excluded];
  return {
    mode: "filters",
    filters: toApiFilters(filters),
    timezone: "UTC",
    ...(exclude.length ? { exclude_application_ids: exclude } : {}),
  };
}

/** The ticked rows as a request body, or null when nothing is ticked. */
export function rowSelectionToExport(
  selection: RowSelection,
  filters: ApplicationFilters,
): ResumeExportSelection | null {
  if (selection.kind === "all") return currentFiltersSelection(filters, selection.excluded);
  if (selection.ids.size === 0) return null;
  return { mode: "ids", application_ids: [...selection.ids] };
}

/** How many applications are ticked, given the list's total. */
export function selectedCount(selection: RowSelection, total: number): number {
  return selection.kind === "all" ? Math.max(0, total - selection.excluded.size) : selection.ids.size;
}

export function isRowSelected(selection: RowSelection, id: string): boolean {
  return selection.kind === "all" ? !selection.excluded.has(id) : selection.ids.has(id);
}

export function toggleRow(selection: RowSelection, id: string): RowSelection {
  const flip = (set: ReadonlySet<string>) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };
  return selection.kind === "all"
    ? { kind: "all", excluded: flip(selection.excluded) }
    : { kind: "ids", ids: flip(selection.ids) };
}

/** Ticks (`select`) or unticks every row of the page on screen. */
export function setPageRows(selection: RowSelection, pageIds: string[], select: boolean): RowSelection {
  if (selection.kind === "all") {
    const excluded = new Set(selection.excluded);
    for (const id of pageIds) {
      if (select) excluded.delete(id);
      else excluded.add(id);
    }
    return { kind: "all", excluded };
  }
  const ids = new Set(selection.ids);
  for (const id of pageIds) {
    if (select) ids.add(id);
    else ids.delete(id);
  }
  return { kind: "ids", ids };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
