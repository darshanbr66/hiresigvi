import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { ToastProvider } from "../../../shared/components/ToastContext";
import * as campusDrivesApi from "../campusDrives/api";
import * as candidatesApi from "../candidates/api";
import * as institutionsApi from "../institutions/api";
import * as jobsApi from "../jobs/api";
import * as api from "./api";
import { ApplicationsPage } from "./ApplicationsPage";
import type { ResumeExportPreview } from "./resumeExport";
import { lastQuery, makeApplication, makeJob, pageOf } from "./testUtils";

const auth = vi.hoisted(() => ({ roles: ["ORG_ADMIN"] as string[] }));
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ accessToken: "test-token", user: { roles: auth.roles } }),
}));

const PREVIEW: ResumeExportPreview = {
  matching_applications: 2,
  resumes_available: 2,
  resumes_missing: 0,
  total_size_bytes: 2048,
  limits: { max_files: 100, max_bytes: 250 * 1024 * 1024 },
  exceeds_file_limit: false,
  exceeds_size_limit: false,
  exceeds_limits: false,
  delivery: "zip",
};

function renderPage(url = "/recruiter/applications") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/recruiter/applications" element={<ApplicationsPage />} />
            <Route path="/recruiter/applications/:id" element={<p>Application detail page</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

/** Serves `total` applications 25 at a time, honoring the offset. */
function serveInPages(total: number) {
  return vi.spyOn(api, "listApplicationsPage").mockImplementation(async (query) => {
    const offset = Number(new URLSearchParams(query).get("offset") ?? 0);
    const count = Math.max(0, Math.min(25, total - offset));
    return pageOf(
      Array.from({ length: count }, (_, i) => makeApplication(offset + i + 1)),
      total,
    );
  });
}

const rowBox = (n: number) =>
  screen.getByRole("checkbox", { name: `Select Candidate ${n}’s application to Data Analyst` });
const pageBox = () => screen.getByRole("checkbox", { name: "Select all applications on this page" });
const bar = () => screen.getByRole("status", { name: "Selection" });
const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Download resumes" }));

describe("ApplicationsPage — bulk resume download", () => {
  let previewSpy: MockInstance<typeof api.previewResumeExport>;

  beforeEach(() => {
    vi.restoreAllMocks();
    auth.roles = ["ORG_ADMIN"];
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([makeJob("job-1", "Data Analyst")]);
    vi.spyOn(candidatesApi, "listCandidates").mockResolvedValue([]);
    vi.spyOn(campusDrivesApi, "listCampusDrives").mockResolvedValue([]);
    vi.spyOn(institutionsApi, "listInstitutions").mockResolvedValue([]);
    previewSpy = vi.spyOn(api, "previewResumeExport").mockResolvedValue(PREVIEW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Renders two pages of rows: allow for a busy machine.
  it("selecting a row doesn't open it, and the selection survives paging", { timeout: 15_000 }, async () => {
    const list = serveInPages(30);
    renderPage();
    await screen.findByText("Candidate 1");

    fireEvent.click(rowBox(1));
    fireEvent.click(rowBox(3));
    expect(screen.queryByText("Application detail page")).not.toBeInTheDocument();
    expect(bar()).toHaveTextContent("2 selected.");

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(lastQuery(list).get("offset")).toBe("25"));
    await screen.findByText("Candidate 26");
    fireEvent.click(rowBox(26));
    expect(bar()).toHaveTextContent("3 selected.");

    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    await screen.findByText("Candidate 1");
    expect(rowBox(1)).toBeChecked();
    expect(rowBox(2)).not.toBeChecked();

    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Selected applications (3)" }));
    await waitFor(() =>
      expect(previewSpy).toHaveBeenCalledWith(
        { mode: "ids", application_ids: ["app-1", "app-3", "app-26"] },
        "test-token",
      ),
    );
    expect(screen.getByText("The 3 applications you selected.")).toBeInTheDocument();
  });

  it("the page checkbox selects the page, then offers every matching application", async () => {
    serveInPages(60);
    renderPage();
    await screen.findByText("Candidate 1");

    fireEvent.click(pageBox());
    expect(rowBox(25)).toBeChecked();
    expect(bar()).toHaveTextContent("25 selected.");

    fireEvent.click(screen.getByRole("button", { name: "Select all 60 matching applications" }));
    expect(bar()).toHaveTextContent("All 60 matching applications are selected.");

    // Unticking one row after "select all" excludes just that row.
    fireEvent.click(rowBox(2));
    expect(pageBox()).not.toBeChecked();
    expect(pageBox()).toHaveProperty("indeterminate", true);
    fireEvent.click(screen.getByRole("button", { name: "Download selected resumes" }));
    await waitFor(() =>
      expect(previewSpy).toHaveBeenCalledWith(
        { mode: "filters", filters: {}, timezone: "UTC", exclude_application_ids: ["app-2"] },
        "test-token",
      ),
    );
    expect(
      screen.getByText("All 59 applications matching the current filters, except 1 you unticked."),
    ).toBeInTheDocument();
  });

  it("clear selection unticks everything", async () => {
    serveInPages(3);
    renderPage();
    await screen.findByText("Candidate 1");
    fireEvent.click(pageBox());
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(rowBox(1)).not.toBeChecked();
    expect(screen.queryByRole("status", { name: "Selection" })).not.toBeInTheDocument();
  });

  it("changing the filters clears the selection", async () => {
    const list = serveInPages(3);
    renderPage();
    await screen.findByText("Candidate 1");
    fireEvent.click(rowBox(1));
    expect(bar()).toHaveTextContent("1 selected.");

    fireEvent.change(screen.getByRole("searchbox", { name: "Search applications" }), {
      target: { value: "cand" },
    });
    await waitFor(() => expect(lastQuery(list).get("q")).toBe("cand"));
    await waitFor(() => expect(screen.queryByRole("status", { name: "Selection" })).not.toBeInTheDocument());
    expect(rowBox(1)).not.toBeChecked();
  });

  it("'Selected applications' is unavailable until something is ticked", async () => {
    serveInPages(3);
    renderPage();
    await screen.findByText("Candidate 1");
    openMenu();
    expect(screen.getByRole("menuitem", { name: "Selected applications (0)" })).toBeDisabled();
  });

  it("date presets use the browser's calendar and timezone with the list's other filters", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 8, 10, 0, 15)); // 00:15 on 10 Sept, local time
    serveInPages(3);
    renderPage("/recruiter/applications?status=SHORTLISTED&from=2020-01-01");
    await screen.findByText("Candidate 1");
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    const cases: [string, string, string][] = [
      ["Today", "2026-09-10", "2026-09-10"],
      ["Yesterday", "2026-09-09", "2026-09-09"],
      ["Last 7 days", "2026-09-04", "2026-09-10"],
      ["Last 30 days", "2026-08-12", "2026-09-10"],
    ];
    for (const [label, from, to] of cases) {
      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: label }));
      await waitFor(() =>
        expect(previewSpy).toHaveBeenLastCalledWith(
          {
            mode: "filters",
            filters: { status: "SHORTLISTED", applied_from: from, applied_to: to },
            timezone,
          },
          "test-token",
        ),
      );
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText(new RegExp(`in your timezone, ${timezone}`))).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    }
  });

  it("'All matching current filters' sends exactly the list's filters", async () => {
    serveInPages(3);
    renderPage("/recruiter/applications?job=job-1&from=2026-09-01&to=2026-09-30");
    await screen.findByText("Candidate 1");
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "All matching current filters" }));
    await waitFor(() =>
      expect(previewSpy).toHaveBeenCalledWith(
        {
          mode: "filters",
          filters: { job_id: "job-1", applied_from: "2026-09-01", applied_to: "2026-09-30" },
          timezone: "UTC",
        },
        "test-token",
      ),
    );
  });

  it("'Custom range…' asks for the days", async () => {
    serveInPages(3);
    renderPage();
    await screen.findByText("Candidate 1");
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Custom range…" }));
    expect(await screen.findByRole("dialog", { name: /custom range/ })).toBeInTheDocument();
    expect(screen.getByLabelText("From")).toBeInTheDocument();
    expect(screen.getByLabelText("To")).toBeInTheDocument();
  });

  it("a recruiter can download too", async () => {
    auth.roles = ["RECRUITER"];
    serveInPages(3);
    renderPage();
    await screen.findByText("Candidate 1");
    expect(screen.getByRole("button", { name: "Download resumes" })).toBeInTheDocument();
    expect(rowBox(1)).toBeInTheDocument();
  });

  it.each(["HIRING_MANAGER", "INTERVIEWER"])(
    "%s sees no selection column and no download menu",
    async (role) => {
      auth.roles = [role];
      serveInPages(3);
      renderPage();
      await screen.findByText("Candidate 1");
      expect(screen.queryByRole("button", { name: "Download resumes" })).not.toBeInTheDocument();
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    },
  );
});
