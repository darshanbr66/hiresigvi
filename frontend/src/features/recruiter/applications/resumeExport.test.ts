import { describe, expect, it } from "vitest";
import { dispositionFilename } from "../../../lib/apiClient";
import { EMPTY_FILTERS } from "./applicationFilters";
import {
  NO_SELECTION,
  currentFiltersSelection,
  dateRangeSelection,
  formatBytes,
  isRowSelected,
  localIsoDate,
  presetRange,
  rowSelectionToExport,
  selectedCount,
  setPageRows,
  toggleRow,
  type RowSelection,
} from "./resumeExport";

describe("date presets", () => {
  // 00:30 local time on 1 March 2026: "today" must not slip to 28 Feb the way
  // a UTC-based date would for any timezone east of UTC.
  const justAfterMidnight = new Date(2026, 2, 1, 0, 30);

  it("count days in the browser's own calendar, both ends inclusive", () => {
    expect(localIsoDate(justAfterMidnight)).toBe("2026-03-01");
    expect(presetRange("today", justAfterMidnight)).toEqual({ from: "2026-03-01", to: "2026-03-01" });
    expect(presetRange("yesterday", justAfterMidnight)).toEqual({
      from: "2026-02-28",
      to: "2026-02-28",
    });
    expect(presetRange("last7", justAfterMidnight)).toEqual({ from: "2026-02-23", to: "2026-03-01" });
    expect(presetRange("last30", justAfterMidnight)).toEqual({ from: "2026-01-31", to: "2026-03-01" });
  });

  it("cross year boundaries", () => {
    expect(presetRange("yesterday", new Date(2027, 0, 1, 9))).toEqual({
      from: "2026-12-31",
      to: "2026-12-31",
    });
  });
});

describe("export selections", () => {
  const filters = {
    ...EMPTY_FILTERS,
    job: "job-1",
    status: "SHORTLISTED" as const,
    q: " jane ",
    appliedFrom: "2026-01-01",
    appliedTo: "2026-01-31",
  };

  it("a date range replaces the list's dates, keeps its other filters and sends the timezone", () => {
    expect(dateRangeSelection(filters, { from: "2026-09-10", to: "2026-09-12" }, "Asia/Kolkata")).toEqual({
      mode: "filters",
      filters: {
        job_id: "job-1",
        status: "SHORTLISTED",
        q: "jane",
        applied_from: "2026-09-10",
        applied_to: "2026-09-12",
      },
      timezone: "Asia/Kolkata",
    });
  });

  it("'all matching' is exactly the list's filters, with the list's UTC days", () => {
    expect(currentFiltersSelection(filters)).toEqual({
      mode: "filters",
      filters: {
        job_id: "job-1",
        status: "SHORTLISTED",
        q: "jane",
        applied_from: "2026-01-01",
        applied_to: "2026-01-31",
      },
      timezone: "UTC",
    });
    expect(currentFiltersSelection(EMPTY_FILTERS, ["app-2"])).toEqual({
      mode: "filters",
      filters: {},
      timezone: "UTC",
      exclude_application_ids: ["app-2"],
    });
  });

  it("ticked rows become IDs; 'select all matching' becomes filters minus the unticked", () => {
    expect(rowSelectionToExport(NO_SELECTION, filters)).toBeNull();
    expect(rowSelectionToExport({ kind: "ids", ids: new Set(["a", "b"]) }, filters)).toEqual({
      mode: "ids",
      application_ids: ["a", "b"],
    });
    const all: RowSelection = { kind: "all", excluded: new Set(["c"]) };
    expect(rowSelectionToExport(all, EMPTY_FILTERS)).toEqual({
      mode: "filters",
      filters: {},
      timezone: "UTC",
      exclude_application_ids: ["c"],
    });
  });
});

describe("row selection", () => {
  it("toggles single rows in both modes", () => {
    let selection: RowSelection = NO_SELECTION;
    selection = toggleRow(selection, "a");
    expect(isRowSelected(selection, "a")).toBe(true);
    selection = toggleRow(selection, "a");
    expect(isRowSelected(selection, "a")).toBe(false);

    let all: RowSelection = { kind: "all", excluded: new Set() };
    expect(isRowSelected(all, "anything")).toBe(true);
    all = toggleRow(all, "a");
    expect(isRowSelected(all, "a")).toBe(false);
    expect(selectedCount(all, 40)).toBe(39);
  });

  it("selects and unselects a whole page without touching other pages", () => {
    let selection: RowSelection = { kind: "ids", ids: new Set(["page1-a"]) };
    selection = setPageRows(selection, ["page2-a", "page2-b"], true);
    expect(selectedCount(selection, 50)).toBe(3);
    selection = setPageRows(selection, ["page2-a", "page2-b"], false);
    expect(selection).toEqual({ kind: "ids", ids: new Set(["page1-a"]) });

    const all = setPageRows({ kind: "all", excluded: new Set() }, ["x", "y"], false);
    expect(selectedCount(all, 10)).toBe(8);
    expect(setPageRows(all, ["x"], true)).toEqual({ kind: "all", excluded: new Set(["y"]) });
  });
});

describe("formatting", () => {
  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(250 * 1024 * 1024)).toBe("250.0 MB");
  });

  it("reads the exact UTF-8 file name from Content-Disposition, else the plain one", () => {
    expect(
      dispositionFilename(
        "attachment; filename=\"download_1a2b.pdf\"; filename*=UTF-8''%E0%AE%B0%E0%AE%BE_1a2b.pdf",
      ),
    ).toBe("ரா_1a2b.pdf");
    expect(dispositionFilename('attachment; filename="resume.pdf"')).toBe("resume.pdf");
    expect(dispositionFilename("attachment; filename=\"x.pdf\"; filename*=UTF-8''%E0%")).toBe("x.pdf");
    expect(dispositionFilename(null)).toBeNull();
  });
});
