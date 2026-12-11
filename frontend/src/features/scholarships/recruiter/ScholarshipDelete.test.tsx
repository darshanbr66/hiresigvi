import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type { ScholarshipResponse, ScholarshipSummary } from "../../../types/scholarship";
import * as api from "../api";
import { ScholarshipDetailPage } from "./ScholarshipDetailPage";
import { ScholarshipsPage } from "./ScholarshipsPage";

const auth = vi.hoisted(() => ({ roles: ["RECRUITER"] as string[] }));

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ accessToken: "test-token", user: { roles: auth.roles } }),
}));

const NOW = "2026-12-01T10:00:00Z";

function scholarship(overrides: Partial<ScholarshipResponse> = {}): ScholarshipResponse {
  return {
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
    status: "DRAFT",
    published_at: null,
    created_at: NOW,
    updated_at: NOW,
    publication_problems: [],
    accepting_applications: false,
    application_count: 0,
    ...overrides,
  };
}

function summary(overrides: Partial<ScholarshipSummary> = {}): ScholarshipSummary {
  return {
    id: "sch-1",
    title: "Research Scholarship",
    status: "DRAFT",
    max_amount: "150000.00",
    currency: "INR",
    award_frequency: "ANNUALLY",
    opens_at: null,
    closes_at: null,
    accepting_applications: false,
    application_count: 0,
    created_at: NOW,
    ...overrides,
  };
}

function renderAt(url: string, routes: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>{routes}</Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const MESSAGE = "Are you sure you want to delete this scholarship? This action cannot be undone.";

beforeEach(() => {
  vi.restoreAllMocks();
  auth.roles = ["RECRUITER"];
});

describe("ScholarshipsPage — deleting", () => {
  function renderList() {
    return renderAt(
      "/recruiter/scholarships",
      <>
        <Route path="/recruiter/scholarships" element={<ScholarshipsPage />} />
        <Route path="/recruiter/scholarships/:scholarshipId" element={<p>detail page</p>} />
      </>,
    );
  }

  async function openDelete() {
    fireEvent.click(await screen.findByRole("button", { name: 'Actions for "Research Scholarship"' }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Delete" }));
    return screen.findByRole("alertdialog");
  }

  it("confirms, deletes, refreshes the list and reports success", async () => {
    const list = vi
      .spyOn(api, "listScholarships")
      .mockResolvedValueOnce([summary(), summary({ id: "sch-2", title: "Kept Scholarship" })])
      .mockResolvedValue([summary({ id: "sch-2", title: "Kept Scholarship" })]);
    const remove = vi.spyOn(api, "deleteScholarship").mockResolvedValue(undefined);

    renderList();
    const dialog = await openDelete();
    expect(within(dialog).getByText(MESSAGE)).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete scholarship" }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith("sch-1", "test-token"));
    expect(await screen.findByText('Scholarship "Research Scholarship" was deleted.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Research Scholarship" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("link", { name: "Kept Scholarship" })).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("detail page")).not.toBeInTheDocument();
  });

  it("does nothing when the confirmation is cancelled", async () => {
    vi.spyOn(api, "listScholarships").mockResolvedValue([summary()]);
    const remove = vi.spyOn(api, "deleteScholarship").mockResolvedValue(undefined);

    renderList();
    const dialog = await openDelete();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(remove).not.toHaveBeenCalled();
  });

  it("explains a refusal and keeps the scholarship listed", async () => {
    vi.spyOn(api, "listScholarships").mockResolvedValue([summary({ status: "CLOSED", application_count: 4 })]);
    const reason =
      "This scholarship can't be deleted: 4 applications have been submitted to it, and applicants' " +
      "details, resumes and accepted terms must be kept. Archive it instead: archiving keeps every application.";
    vi.spyOn(api, "deleteScholarship").mockRejectedValue(new ApiError(reason, 409, "scholarship_delete_blocked"));

    renderList();
    const dialog = await openDelete();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete scholarship" }));

    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Research Scholarship" })).toBeInTheDocument();
  });

  it("offers no actions to a read-only role", async () => {
    auth.roles = ["HIRING_MANAGER"];
    vi.spyOn(api, "listScholarships").mockResolvedValue([summary()]);

    renderList();

    expect(await screen.findByRole("link", { name: "Research Scholarship" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Actions for/ })).not.toBeInTheDocument();
  });
});

describe("ScholarshipDetailPage — deleting", () => {
  function renderDetail() {
    return renderAt(
      "/recruiter/scholarships/sch-1",
      <>
        <Route path="/recruiter/scholarships/:scholarshipId" element={<ScholarshipDetailPage />} />
        <Route path="/recruiter/scholarships" element={<p>scholarship list</p>} />
      </>,
    );
  }

  async function openDelete() {
    fireEvent.click(await screen.findByRole("button", { name: "More scholarship actions" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Delete" }));
    return screen.findByRole("alertdialog");
  }

  it("deletes after confirmation and returns to the list", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([]);
    const remove = vi.spyOn(api, "deleteScholarship").mockResolvedValue(undefined);

    renderDetail();
    const dialog = await openDelete();
    expect(within(dialog).getByText(MESSAGE)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete scholarship" }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith("sch-1", "test-token"));
    expect(await screen.findByText("scholarship list")).toBeInTheDocument();
    expect(screen.getByText('Scholarship "Research Scholarship" was deleted.')).toBeInTheDocument();
  });

  it("shows why a published scholarship can't be deleted", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship({ status: "PUBLISHED" }));
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([]);
    const reason =
      "This scholarship can't be deleted: it is published, so candidates can open it and apply right now. " +
      "Close it first, then delete it.";
    vi.spyOn(api, "deleteScholarship").mockRejectedValue(new ApiError(reason, 409, "scholarship_delete_blocked"));

    renderDetail();
    const dialog = await openDelete();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete scholarship" }));

    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Research Scholarship" })).toBeInTheDocument();
  });

  it("offers no delete action to a read-only role", async () => {
    auth.roles = ["HIRING_MANAGER"];
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([]);

    renderDetail();

    expect(await screen.findByRole("heading", { level: 1, name: "Research Scholarship" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More scholarship actions" })).not.toBeInTheDocument();
  });
});
