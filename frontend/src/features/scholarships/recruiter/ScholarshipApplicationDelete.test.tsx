import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiClient } from "../../../lib/apiClient";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type { ScholarshipApplicationDetail, ScholarshipResponse } from "../../../types/scholarship";
import * as api from "../api";
import { ScholarshipApplicationPage } from "./ScholarshipApplicationPage";
import { ScholarshipDetailPage } from "./ScholarshipDetailPage";

const auth = vi.hoisted(() => ({ roles: ["RECRUITER"] as string[] }));

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ accessToken: "test-token", user: { roles: auth.roles } }),
}));

const NOW = "2026-12-01T10:00:00Z";

const scholarship: ScholarshipResponse = {
  id: "sch-1",
  title: "Research Scholarship",
  description: "Support for research.",
  eligible_education_levels: ["MTECH"],
  eligible_study_years: [1],
  max_amount: "150000.00",
  currency: "INR",
  award_frequency: "ANNUALLY",
  opens_at: null,
  closes_at: null,
  terms: "Terms.",
  terms_version: 1,
  status: "PUBLISHED",
  published_at: NOW,
  created_at: NOW,
  updated_at: NOW,
  publication_problems: [],
  accepting_applications: true,
  application_count: 2,
};

function application(overrides: Partial<ScholarshipApplicationDetail> = {}): ScholarshipApplicationDetail {
  return {
    id: "app-1",
    scholarship_id: "sch-1",
    candidate_id: "cand-1",
    status: "SUBMITTED",
    full_name: "Asha Rao",
    email: "asha@example.test",
    phone: "+919876543210",
    education_level: "MTECH",
    study_year: 1,
    institution_name: "IIT Test",
    specialization: "VLSI",
    terms_version_accepted: 1,
    submitted_at: NOW,
    deleted_at: null,
    terms_text_accepted: "The accepted terms.",
    terms_accepted_at: NOW,
    email_verified_at: NOW,
    resume_filename: "asha.pdf",
    resume_content_type: "application/pdf",
    resume_size_bytes: 20480,
    status_changed_at: null,
    status_changed_by_name: null,
    review_note: null,
    ...overrides,
  };
}

const ravi = application({ id: "app-2", full_name: "Ravi Iyer", email: "ravi@example.test" });

function renderAt(url: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/recruiter/scholarships/:scholarshipId" element={<ScholarshipDetailPage />} />
            <Route
              path="/recruiter/scholarships/:scholarshipId/applications/:applicationId"
              element={<ScholarshipApplicationPage />}
            />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

async function choose(menu: string, item: string) {
  fireEvent.click(await screen.findByRole("button", { name: menu }));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: item }));
  return screen.findByRole("alertdialog");
}

const LIST = "/recruiter/scholarships/sch-1";
const DETAIL = `${LIST}/applications/app-1`;
const ROW_MENU = "Actions for Asha Rao's application";
const PAGE_MENU = "More application actions";

beforeEach(() => {
  vi.restoreAllMocks();
  auth.roles = ["RECRUITER"];
  vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship);
  vi.spyOn(api, "getScholarshipApplication").mockResolvedValue(application());
});

describe("deleting from the applicant list", () => {
  it("lets a recruiter delete after confirming, and refreshes the list", async () => {
    const list = vi
      .spyOn(api, "listScholarshipApplications")
      .mockResolvedValueOnce([application(), ravi])
      .mockResolvedValue([ravi]);
    const remove = vi.spyOn(api, "deleteScholarshipApplication").mockResolvedValue(undefined);
    const purge = vi.spyOn(api, "purgeScholarshipApplication").mockResolvedValue(undefined);

    renderAt(LIST);
    const dialog = await choose(ROW_MENU, "Delete");
    // Nothing about retention or a second, permanent step.
    expect(dialog).not.toHaveTextContent(/permanent|soft|retain|kept|archive|database|admin/i);
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete application" }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith("sch-1", "app-1", "test-token"));
    expect(await screen.findByText("Asha Rao's application was deleted.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("link", { name: "Asha Rao" })).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Ravi Iyer" })).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
    expect(purge).not.toHaveBeenCalled();
  });

  it("offers a recruiter neither permanent deletion nor the deleted list", async () => {
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([application()]);
    renderAt(LIST);
    fireEvent.click(await screen.findByRole("button", { name: ROW_MENU }));
    expect(screen.queryByRole("menuitem", { name: "Permanent Delete" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Show current or deleted applicants")).not.toBeInTheDocument();
  });

  it("does nothing when cancelled", async () => {
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([application()]);
    const remove = vi.spyOn(api, "deleteScholarshipApplication").mockResolvedValue(undefined);
    renderAt(LIST);
    const dialog = await choose(ROW_MENU, "Delete");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(remove).not.toHaveBeenCalled();
  });

  it("lets an Org Admin permanently delete a previously deleted application", async () => {
    auth.roles = ["ORG_ADMIN"];
    const list = vi
      .spyOn(api, "listScholarshipApplications")
      .mockImplementation((_id, _token, _status, deleted) =>
        Promise.resolve(deleted ? [application({ deleted_at: NOW })] : [ravi]),
      );
    const remove = vi.spyOn(api, "deleteScholarshipApplication").mockResolvedValue(undefined);
    const purge = vi.spyOn(api, "purgeScholarshipApplication").mockResolvedValue(undefined);

    renderAt(LIST);
    expect(await screen.findByRole("link", { name: "Ravi Iyer" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Asha Rao" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Show current or deleted applicants"), { target: { value: "deleted" } });
    const dialog = await choose(ROW_MENU, "Permanent Delete");
    expect(list).toHaveBeenLastCalledWith("sch-1", "test-token", undefined, true);
    expect(dialog).toHaveTextContent("This action cannot be undone.");
    expect(purge).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Permanently delete" }));

    await waitFor(() => expect(purge).toHaveBeenCalledWith("sch-1", "app-1", "test-token"));
    expect(await screen.findByText("Asha Rao's application was permanently deleted.")).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
  });

  it("shows why an application must be kept", async () => {
    auth.roles = ["ORG_ADMIN"];
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([application({ status: "SELECTED" })]);
    const reason = "This application can't be permanently deleted: the applicant was selected. Nothing was deleted.";
    vi.spyOn(api, "purgeScholarshipApplication").mockRejectedValue(
      new ApiError(reason, 409, "scholarship_application_delete_blocked"),
    );
    renderAt(LIST);
    const dialog = await choose(ROW_MENU, "Permanent Delete");
    fireEvent.click(within(dialog).getByRole("button", { name: "Permanently delete" }));
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Asha Rao" })).toBeInTheDocument();
  });

  it("offers no actions to a read-only role", async () => {
    auth.roles = ["HIRING_MANAGER"];
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([application()]);
    renderAt(LIST);
    expect(await screen.findByRole("link", { name: "Asha Rao" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: ROW_MENU })).not.toBeInTheDocument();
  });
});

describe("deleting from the application page", () => {
  it.each([
    ["RECRUITER", "Delete", "Delete application", "deleteScholarshipApplication"],
    ["ORG_ADMIN", "Permanent Delete", "Permanently delete", "purgeScholarshipApplication"],
  ] as const)("%s: confirms, then returns to the applicant list", async (role, item, confirm, call) => {
    auth.roles = [role];
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([ravi]);
    const remove = vi.spyOn(api, call).mockResolvedValue(undefined);
    renderAt(DETAIL);
    const dialog = await choose(PAGE_MENU, item);
    fireEvent.click(within(dialog).getByRole("button", { name: confirm }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("sch-1", "app-1", "test-token"));
    expect(await screen.findByRole("heading", { level: 1, name: "Research Scholarship" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Ravi Iyer" })).toBeInTheDocument();
  });

  it("stays on the page and shows a failure", async () => {
    vi.spyOn(api, "deleteScholarshipApplication").mockRejectedValue(
      new ApiError("Scholarship application not found.", 404, "not_found"),
    );
    renderAt(DETAIL);
    const dialog = await choose(PAGE_MENU, "Delete");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete application" }));
    expect(await screen.findByText("Scholarship application not found.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Asha Rao" })).toBeInTheDocument();
  });

  it("tells an Org Admin when the application was deleted", async () => {
    auth.roles = ["ORG_ADMIN"];
    vi.spyOn(api, "getScholarshipApplication").mockResolvedValue(application({ deleted_at: NOW }));
    renderAt(DETAIL);
    expect(await screen.findByText(/was deleted from the applicant list on/)).toBeInTheDocument();
  });

  it("offers nothing to a read-only role", async () => {
    auth.roles = ["HIRING_MANAGER"];
    renderAt(DETAIL);
    expect(await screen.findByRole("heading", { level: 1, name: "Asha Rao" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: PAGE_MENU })).not.toBeInTheDocument();
  });
});

it("calls the two separate endpoints", async () => {
  const del = vi.spyOn(apiClient, "delete").mockResolvedValue(undefined);
  await api.deleteScholarshipApplication("s", "a", "t");
  await api.purgeScholarshipApplication("s", "a", "t");
  expect(del.mock.calls.map(([path]) => path)).toEqual([
    "/api/v1/recruiter/scholarships/s/applications/a",
    "/api/v1/recruiter/scholarships/s/applications/a/permanent",
  ]);
});
