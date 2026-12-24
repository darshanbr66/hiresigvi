import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type { JobResponse } from "../../../types/recruitment";
import { JobsPage } from "./JobsPage";
import * as jobsApi from "./api";
import { ApiError } from "../../../lib/apiClient";
import { friendlyMessage } from "../../../lib/apiErrors";
import { DEFAULT_ERROR_MESSAGE } from "../../../lib/describeError";

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ accessToken: "test-token" }),
}));

const sampleJob: JobResponse = {
  id: "job-1",
  organization_id: "org-1",
  title: "Backend Engineer",
  department: null,
  location: null,
  employment_type: null,
  description: "Build things.",
  description_visible: true,
  status: "OPEN",
  openings_count: 1,
  created_by: "user-1",
  deleted_at: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <JobsPage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** Delete lives in the row's actions menu. */
function openDeleteFromMenu(title: string) {
  fireEvent.click(screen.getByRole("button", { name: `Actions for “${title}”` }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
}

function manyJobs(count: number): JobResponse[] {
  return Array.from({ length: count }, (_, i) => ({
    ...sampleJob,
    id: `job-${i + 1}`,
    title: `Role ${i + 1}`,
    employment_type: i % 3 === 0 ? "INTERNSHIP" : "FULL_TIME",
  }));
}

describe("JobsPage delete flow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a skeleton while loading, then the job row", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([sampleJob]);

    const { container } = renderPage();
    expect(container.querySelector(".skeleton-table")).toBeInTheDocument();

    await screen.findByText("Backend Engineer");
    expect(container.querySelector(".skeleton-table")).not.toBeInTheDocument();
  });

  it("requires a reason, shows a loading state, and deletes the job on confirm", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([sampleJob]);
    let resolveDelete: (value: JobResponse) => void;
    const deleteSpy = vi.spyOn(jobsApi, "deleteJob").mockReturnValue(
      new Promise((resolve) => {
        resolveDelete = resolve;
      }),
    );

    renderPage();
    await screen.findByText("Backend Engineer");

    openDeleteFromMenu("Backend Engineer");
    const dialog = await screen.findByRole("dialog", { name: "Delete job" });

    // Programmatic submit bypasses the native `required` block, exercising
    // the app's own reason check — nothing is called for an empty reason.
    fireEvent.submit(dialog.querySelector("form")!);
    expect(deleteSpy).not.toHaveBeenCalled();
    await screen.findByText("A reason for deletion is required.");

    fireEvent.change(within(dialog).getByLabelText("Reason for deletion"), {
      target: { value: "Requisition cancelled" },
    });
    fireEvent.submit(dialog.querySelector("form")!);

    await waitFor(() =>
      expect(deleteSpy).toHaveBeenCalledWith("job-1", { reason: "Requisition cancelled" }, "test-token"),
    );
    // Duplicate-click prevention: the button is disabled while the request is in flight.
    expect(within(dialog).getByRole("button", { name: /deleting/i })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: /deleting/i }));
    expect(deleteSpy).toHaveBeenCalledTimes(1);

    resolveDelete!({ ...sampleJob, deleted_at: new Date().toISOString() });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete job" })).not.toBeInTheDocument());
  });

  it("shows a server error inside the modal and keeps it open on failure", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([sampleJob]);
    vi.spyOn(jobsApi, "deleteJob").mockRejectedValue(new Error("network down"));

    renderPage();
    await screen.findByText("Backend Engineer");

    openDeleteFromMenu("Backend Engineer");
    const dialog = await screen.findByRole("dialog", { name: "Delete job" });
    fireEvent.change(within(dialog).getByLabelText("Reason for deletion"), {
      target: { value: "Requisition cancelled" },
    });
    fireEvent.submit(dialog.querySelector("form")!);

    // A failure in the browser code itself isn't a connection problem, and
    // its own text is never shown.
    await screen.findByText(DEFAULT_ERROR_MESSAGE);
    expect(screen.queryByText("network down")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Delete job" })).toBeInTheDocument();
  });
});

describe("JobsPage employment types", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("creates an internship with only the details that apply to it", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([]);
    const createSpy = vi
      .spyOn(jobsApi, "createJob")
      .mockResolvedValue({ ...sampleJob, employment_type: "INTERNSHIP" });

    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Create your first job" }));
    const dialog = await screen.findByRole("dialog", { name: "Create a job" });

    // Defaults to full-time, which offers a joining date but no stipend status.
    const typeSelect = within(dialog).getByLabelText("Employment type");
    expect(typeSelect).toHaveValue("FULL_TIME");
    expect(within(dialog).getByLabelText("Expected joining date")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Paid or unpaid")).not.toBeInTheDocument();

    fireEvent.change(typeSelect, { target: { value: "INTERNSHIP" } });
    expect(within(dialog).queryByLabelText("Expected joining date")).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Data Intern" } });
    fireEvent.change(within(dialog).getByLabelText("Duration (months)"), { target: { value: "6" } });
    fireEvent.change(within(dialog).getByLabelText("Paid or unpaid"), { target: { value: "true" } });
    fireEvent.change(within(dialog).getByLabelText("Stipend from"), { target: { value: "15000" } });
    fireEvent.change(within(dialog).getByLabelText("Currency"), { target: { value: "inr" } });
    fireEvent.change(within(dialog).getByLabelText("Period"), { target: { value: "MONTHLY" } });
    fireEvent.change(dialog.querySelector("textarea[required]")!, { target: { value: "Learn things." } });
    fireEvent.submit(dialog.querySelector("form")!);

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    const payload = createSpy.mock.calls[0][0];
    expect(payload).toMatchObject({
      title: "Data Intern",
      employment_type: "INTERNSHIP",
      duration_months: 6,
      is_paid: true,
      compensation_min: "15000",
      compensation_max: null,
      compensation_currency: "INR",
      compensation_period: "MONTHLY",
    });
    expect(payload).not.toHaveProperty("expected_joining_date");
    expect(payload).not.toHaveProperty("hours_per_week");
  });

  it("shows each job's type and filters by it", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([
      { ...sampleJob, id: "job-1", title: "Backend Engineer", employment_type: "FULL_TIME" },
      { ...sampleJob, id: "job-2", title: "Weekend Support", employment_type: "PART_TIME" },
    ]);

    renderPage();
    await screen.findByText("Backend Engineer");
    expect(screen.getByRole("cell", { name: "Part-time" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "Employment type" }), {
      target: { value: "PART_TIME" },
    });
    expect(screen.queryByText("Backend Engineer")).not.toBeInTheDocument();
    expect(screen.getByText("Weekend Support")).toBeInTheDocument();
  });
});

describe("JobsPage row actions menu", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["DRAFT", ["AI Match", "Edit", "Publish", "Delete"]],
    ["OPEN", ["AI Match", "Edit", "Put on hold", "Close", "Delete"]],
    ["ON_HOLD", ["AI Match", "Edit", "Reopen", "Close", "Delete"]],
    ["CLOSED", ["AI Match", "Edit", "Reopen", "Delete"]],
  ] as const)("offers only the actions valid for a %s job", async (status, expected) => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([{ ...sampleJob, status }]);

    renderPage();
    await screen.findByText("Backend Engineer");
    // no row actions are shown until the menu is opened
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Actions for “Backend Engineer”" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(expected);
    // Delete is set apart from the rest
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  it("publishes a draft from the menu", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([{ ...sampleJob, status: "DRAFT" }]);
    const updateSpy = vi.spyOn(jobsApi, "updateJob").mockResolvedValue({ ...sampleJob, status: "OPEN" });

    renderPage();
    await screen.findByText("Backend Engineer");
    fireEvent.click(screen.getByRole("button", { name: "Actions for “Backend Engineer”" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Publish" }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith("job-1", { status: "OPEN" }, "test-token"));
  });

  it("asks for confirmation before closing a job", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([sampleJob]);
    const updateSpy = vi.spyOn(jobsApi, "updateJob").mockResolvedValue({ ...sampleJob, status: "CLOSED" });

    renderPage();
    await screen.findByText("Backend Engineer");
    fireEvent.click(screen.getByRole("button", { name: "Actions for “Backend Engineer”" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Close" }));

    expect(updateSpy).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Close job" }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith("job-1", { status: "CLOSED" }, "test-token"));
  });
});

describe("JobsPage pagination", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function rowTitles() {
    return Array.from(document.querySelectorAll(".jobs-table tbody .cell-title .cell-clamp")).map(
      (cell) => cell.textContent,
    );
  }

  it("shows 10 jobs per page with numbered pages", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue(manyJobs(23));

    renderPage();
    await screen.findByText("Role 1");
    expect(rowTitles()).toHaveLength(10);
    expect(screen.getByText("Showing 1–10 of 23 jobs")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Page 1" })).toHaveAttribute("aria-current", "page");

    fireEvent.click(screen.getByRole("button", { name: "Page 3" }));
    expect(rowTitles()).toEqual(["Role 21", "Role 22", "Role 23"]);
    expect(screen.getByText("Showing 21–23 of 23 jobs")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    // row numbers continue across pages
    expect(document.querySelector(".jobs-table tbody .cell-index")?.textContent).toBe("21");
  });

  it("searches and filters the whole list, returning to page 1", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue(manyJobs(23));

    renderPage();
    await screen.findByText("Role 1");
    fireEvent.click(screen.getByRole("button", { name: "Page 3" }));

    // "Role 2" matches Role 2 and Role 20–23 — four of them only on later pages
    fireEvent.change(screen.getByPlaceholderText("Search by title, department, or location…"), {
      target: { value: "Role 2" },
    });
    expect(rowTitles()).toEqual(["Role 2", "Role 20", "Role 21", "Role 22", "Role 23"]);
    expect(screen.getByText("Showing 1–5 of 5 jobs")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Search by title, department, or location…"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Page 2" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Employment type" }), {
      target: { value: "INTERNSHIP" },
    });
    // internships are every third job: 1, 4, …, 22 — eight in all, one page
    expect(screen.getByText("Showing 1–8 of 8 jobs")).toBeInTheDocument();
    expect(rowTitles()[0]).toBe("Role 1");
  });

  it("shows an empty state when nothing matches", async () => {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue(manyJobs(12));

    renderPage();
    await screen.findByText("Role 1");
    fireEvent.change(screen.getByPlaceholderText("Search by title, department, or location…"), {
      target: { value: "no such role" },
    });
    expect(screen.getByText("No jobs match these filters")).toBeInTheDocument();
    expect(document.querySelector(".jobs-table")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Pagination" })).not.toBeInTheDocument();
  });
});

describe("JobsPage form errors", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  async function openCreate() {
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([]);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Create your first job" }));
    const dialog = await screen.findByRole("dialog", { name: "Create a job" });
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Data Intern" } });
    fireEvent.change(dialog.querySelector("textarea[required]")!, { target: { value: "Learn things." } });
    return dialog;
  }

  function validationError(details: { field: string; message: string }[]) {
    return new ApiError(
      friendlyMessage({ status: 422, code: "validation_error", message: "Request validation failed.", details }),
      422,
      "validation_error",
      details,
    );
  }

  it("puts the server's field problems under their fields, with a summary that takes focus", async () => {
    const dialog = await openCreate();
    vi.spyOn(jobsApi, "createJob").mockRejectedValue(
      validationError([
        { field: "title", message: "String should have at most 200 characters" },
        { field: "openings_count", message: "Input should be less than or equal to 500" },
      ]),
    );
    fireEvent.submit(dialog.querySelector("form")!);

    const summary = await within(dialog).findByRole("group", { name: "Please fix 2 problems before continuing" });
    expect(summary).toHaveFocus();
    const title = within(dialog).getByLabelText("Title");
    expect(title).toHaveAttribute("aria-invalid", "true");
    expect(title).toHaveAccessibleDescription("Use at most 200 characters.");
    expect(within(dialog).getByLabelText("Number of openings")).toHaveAccessibleDescription("Enter 500 or less.");
    // Said once per field: no form-level copy of the same problems.
    expect(within(dialog).queryByText(/Please check the form/)).not.toBeInTheDocument();

    // Editing a field clears its message.
    fireEvent.change(title, { target: { value: "Data Intern II" } });
    expect(title).not.toHaveAttribute("aria-invalid");
  });

  it("focuses the one field the server refused", async () => {
    const dialog = await openCreate();
    vi.spyOn(jobsApi, "createJob").mockRejectedValue(
      validationError([{ field: "title", message: "String should have at most 200 characters" }]),
    );
    fireEvent.submit(dialog.querySelector("form")!);

    const title = within(dialog).getByLabelText("Title");
    await waitFor(() => expect(title).toHaveFocus());
    expect(within(dialog).queryByRole("group", { name: /Please fix/ })).not.toBeInTheDocument();
  });

  it("keeps problems with fields the form doesn't show in one form-level message", async () => {
    const dialog = await openCreate();
    vi.spyOn(jobsApi, "createJob").mockRejectedValue(
      validationError([{ field: "employment_details.duration_months", message: "Field required" }]),
    );
    fireEvent.submit(dialog.querySelector("form")!);

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Employment details, duration months: This field is required.",
    );
  });

  it("marks an invalid number of openings and focuses it before sending anything", async () => {
    const dialog = await openCreate();
    const create = vi.spyOn(jobsApi, "createJob");
    const openings = within(dialog).getByLabelText("Number of openings");
    fireEvent.change(openings, { target: { value: "0" } });
    fireEvent.submit(dialog.querySelector("form")!);

    await waitFor(() => expect(openings).toHaveFocus());
    expect(openings).toHaveAttribute("aria-invalid", "true");
    expect(openings).toHaveAccessibleDescription("Number of openings must be a positive whole number.");
    expect(create).not.toHaveBeenCalled();
  });
});
