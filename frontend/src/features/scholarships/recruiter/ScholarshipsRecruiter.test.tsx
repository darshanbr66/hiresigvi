import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type {
  ScholarshipApplicationDetail,
  ScholarshipResponse,
  ScholarshipSummary,
} from "../../../types/scholarship";
import * as api from "../api";
import { ScholarshipApplicationPage, ScholarshipApplicationRedirect } from "./ScholarshipApplicationPage";
import { ScholarshipDetailPage } from "./ScholarshipDetailPage";
import { ScholarshipEditorPage } from "./ScholarshipEditorPage";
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
    opens_at: "2026-12-01T00:00:00Z",
    closes_at: "2027-01-31T18:29:59Z",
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
  const { id, title, status, max_amount, currency, award_frequency, opens_at, closes_at } = scholarship();
  return {
    id,
    title,
    status,
    max_amount,
    currency,
    award_frequency,
    opens_at,
    closes_at,
    accepting_applications: false,
    application_count: 3,
    created_at: NOW,
    ...overrides,
  };
}

const application: ScholarshipApplicationDetail = {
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
  terms_text_accepted: "The accepted terms.",
  terms_accepted_at: NOW,
  email_verified_at: NOW,
  resume_filename: "asha.pdf",
  resume_content_type: "application/pdf",
  resume_size_bytes: 20480,
  status_changed_at: null,
  status_changed_by_name: null,
  review_note: null,
};

function renderAt(url: string, routes: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            {routes}
            <Route path="/recruiter/scholarships/:scholarshipId" element={<p>detail page</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  auth.roles = ["RECRUITER"];
});

describe("ScholarshipsPage", () => {
  it("lists scholarships with status, award and application counts", async () => {
    vi.spyOn(api, "listScholarships").mockResolvedValue([summary()]);
    renderAt("/recruiter/scholarships", <Route path="/recruiter/scholarships" element={<ScholarshipsPage />} />);

    const row = (await screen.findByRole("link", { name: "Research Scholarship" })).closest("tr") as HTMLElement;
    expect(within(row).getByText("Draft")).toBeInTheDocument();
    expect(within(row).getByText("Up to ₹1,50,000 per year")).toBeInTheDocument();
    expect(within(row).getByText("3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ New scholarship" })).toBeInTheDocument();
  });

  it("filters by status on the server", async () => {
    const list = vi.spyOn(api, "listScholarships").mockResolvedValue([]);
    renderAt("/recruiter/scholarships", <Route path="/recruiter/scholarships" element={<ScholarshipsPage />} />);
    await screen.findByText("No scholarships yet");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "PUBLISHED" } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith("test-token", "PUBLISHED"));
  });

  it("hides creation from read-only roles", async () => {
    auth.roles = ["HIRING_MANAGER"];
    vi.spyOn(api, "listScholarships").mockResolvedValue([]);
    renderAt("/recruiter/scholarships", <Route path="/recruiter/scholarships" element={<ScholarshipsPage />} />);
    await screen.findByText("No scholarships yet");
    expect(screen.queryByRole("button", { name: "+ New scholarship" })).not.toBeInTheDocument();
  });
});

describe("ScholarshipEditorPage", () => {
  it("creates a draft with the approved fields", async () => {
    const create = vi.spyOn(api, "createScholarship").mockResolvedValue(scholarship());
    renderAt("/recruiter/scholarships/new", <Route path="/recruiter/scholarships/new" element={<ScholarshipEditorPage />} />);

    fireEvent.change(screen.getByLabelText("Scholarship name"), { target: { value: "Research Scholarship" } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Support." } });
    fireEvent.click(screen.getByLabelText("M.Tech"));
    fireEvent.change(screen.getByLabelText(/Maximum amount/), { target: { value: "150000" } });
    fireEvent.change(screen.getByLabelText("Award frequency"), { target: { value: "ANNUALLY" } });
    fireEvent.change(screen.getByLabelText(/Closing date/), { target: { value: "2027-01-31" } });
    fireEvent.click(screen.getByRole("button", { name: "Save as draft" }));

    await screen.findByText("detail page");
    const payload = create.mock.calls[0][0];
    expect(payload).toMatchObject({
      title: "Research Scholarship",
      description: "Support.",
      eligible_education_levels: ["MTECH"],
      eligible_study_years: [],
      max_amount: "150000",
      currency: "INR",
      award_frequency: "ANNUALLY",
      terms: null,
    });
    expect(payload.opens_at).toBeNull(); // optional: left empty, opens on publishing
    expect(new Date(payload.closes_at as string).getDate()).toBe(31);
  });

  it("prefills INR, and saves and displays another currency when HR changes it", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    const update = vi
      .spyOn(api, "updateScholarship")
      .mockResolvedValue(scholarship({ currency: "USD", max_amount: "2000.00", award_frequency: "MONTHLY" }));
    renderAt(
      "/recruiter/scholarships/sch-1/edit",
      <Route path="/recruiter/scholarships/:scholarshipId/edit" element={<ScholarshipEditorPage />} />,
    );

    const currency = await screen.findByLabelText("Currency");
    expect(currency).toHaveValue("INR");
    fireEvent.change(currency, { target: { value: "usd" } });
    expect(currency).toHaveValue("USD");
    fireEvent.change(screen.getByLabelText(/Maximum amount/), { target: { value: "2000" } });
    fireEvent.change(screen.getByLabelText("Award frequency"), { target: { value: "MONTHLY" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByText("detail page");
    expect(update).toHaveBeenCalledWith(
      "sch-1",
      { max_amount: "2000", currency: "USD", award_frequency: "MONTHLY" },
      "test-token",
    );
  });

  it("shows what empty application dates mean", async () => {
    vi.spyOn(api, "listScholarships").mockResolvedValue([
      summary({ id: "a", title: "A", opens_at: null, closes_at: null }),
    ]);
    renderAt("/recruiter/scholarships", <Route path="/recruiter/scholarships" element={<ScholarshipsPage />} />);
    expect(await screen.findByText("On publishing")).toBeInTheDocument();
    expect(screen.getByText("No closing date")).toBeInTheDocument();
  });

  it("formats each currency", async () => {
    vi.spyOn(api, "listScholarships").mockResolvedValue([
      summary({ id: "a", title: "A" }),
      summary({ id: "b", title: "B", currency: "USD", max_amount: "2000.00", award_frequency: "MONTHLY" }),
      summary({ id: "c", title: "C", currency: "EUR", max_amount: "500.00", award_frequency: "ONE_TIME" }),
    ]);
    renderAt("/recruiter/scholarships", <Route path="/recruiter/scholarships" element={<ScholarshipsPage />} />);
    expect(await screen.findByText("Up to ₹1,50,000 per year")).toBeInTheDocument();
    expect(screen.getByText("Up to $2,000 per month")).toBeInTheDocument();
    expect(screen.getByText("Up to €500 one-time")).toBeInTheDocument();
  });

  it("sends only the changed fields when editing, and shows what blocks a live scholarship", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship({ status: "PUBLISHED" }));
    const update = vi.spyOn(api, "updateScholarship").mockRejectedValue(
      new ApiError("Incomplete", 422, "scholarship_incomplete", [], { problems: ["Add the terms."] }),
    );
    renderAt(
      "/recruiter/scholarships/sch-1/edit",
      <Route path="/recruiter/scholarships/:scholarshipId/edit" element={<ScholarshipEditorPage />} />,
    );

    fireEvent.change(await screen.findByLabelText(/Candidate terms/), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Add the terms.")).toBeInTheDocument();
    expect(update).toHaveBeenCalledWith("sch-1", { terms: null }, "test-token");
  });
});

describe("ScholarshipDetailPage", () => {
  function renderDetail() {
    return renderAt(
      "/recruiter/scholarships/sch-1/view",
      <Route path="/recruiter/scholarships/:scholarshipId/view" element={<ScholarshipDetailPage />} />,
    );
  }

  it("publishes a complete draft after confirmation", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([]);
    const change = vi
      .spyOn(api, "changeScholarshipStatus")
      .mockResolvedValue(scholarship({ status: "PUBLISHED", accepting_applications: true }));
    renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish" }));

    await waitFor(() => expect(change).toHaveBeenCalledWith("sch-1", "PUBLISHED", "test-token"));
    expect(await screen.findByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("blocks publishing an incomplete draft and lists what's missing", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(
      scholarship({ publication_problems: ["Set the closing date."] }),
    );
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([]);
    renderDetail();

    expect(await screen.findByText("Set the closing date.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Archive" })).toBeEnabled();
  });

  it("lists applicants with a status filter", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship({ status: "PUBLISHED", application_count: 1 }));
    const list = vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([application]);
    renderDetail();

    const link = await screen.findByRole("link", { name: "Asha Rao" });
    expect(link).toHaveAttribute("href", "/recruiter/scholarships/sch-1/applications/app-1");
    fireEvent.change(screen.getByLabelText("Filter applicants by status"), { target: { value: "SELECTED" } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith("sch-1", "test-token", "SELECTED", false));
  });

  it("offers no status actions to read-only roles", async () => {
    auth.roles = ["HIRING_MANAGER"];
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship({ status: "PUBLISHED" }));
    vi.spyOn(api, "listScholarshipApplications").mockResolvedValue([]);
    renderDetail();

    await screen.findByRole("heading", { level: 1, name: "Research Scholarship" });
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
  });
});

describe("ScholarshipApplicationPage", () => {
  const route = (
    <Route
      path="/recruiter/scholarships/:scholarshipId/applications/:applicationId"
      element={<ScholarshipApplicationPage />}
    />
  );

  it("shows the accepted terms and changes the status with a note", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship({ status: "PUBLISHED" }));
    vi.spyOn(api, "getScholarshipApplication").mockResolvedValue(application);
    const change = vi
      .spyOn(api, "changeScholarshipApplicationStatus")
      .mockResolvedValue({ ...application, status: "UNDER_REVIEW", review_note: "Strong profile" });
    renderAt("/recruiter/scholarships/sch-1/applications/app-1", route);

    expect(await screen.findByText("The accepted terms.")).toBeInTheDocument();
    const select = screen.getByLabelText("Move to");
    // Only the moves the workflow allows from SUBMITTED.
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Choose a status…",
      "Under review",
      "Not selected",
    ]);
    fireEvent.change(select, { target: { value: "UNDER_REVIEW" } });
    fireEvent.change(screen.getByLabelText(/Review note/), { target: { value: "Strong profile" } });
    fireEvent.click(screen.getByRole("button", { name: "Update status" }));

    await waitFor(() =>
      expect(change).toHaveBeenCalledWith(
        "sch-1",
        "app-1",
        { status: "UNDER_REVIEW", note: "Strong profile" },
        "test-token",
      ),
    );
  });

  it("downloads the resume through the authenticated API", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    vi.spyOn(api, "getScholarshipApplication").mockResolvedValue(application);
    const download = vi
      .spyOn(api, "downloadScholarshipResume")
      .mockResolvedValue({ blob: new Blob(["%PDF"]), filename: "asha.pdf" });
    const createUrl = vi.fn(() => "blob:resume");
    Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() });
    renderAt("/recruiter/scholarships/sch-1/applications/app-1", route);

    fireEvent.click(await screen.findByRole("button", { name: "Download resume" }));
    await waitFor(() => expect(download).toHaveBeenCalledWith("sch-1", "app-1", "test-token"));
    await waitFor(() => expect(createUrl).toHaveBeenCalled());
  });

  /** The names files were saved under (what `triggerBlobDownload` clicked). */
  function captureSavedNames() {
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:resume"), revokeObjectURL: vi.fn() });
    return saved;
  }

  it("saves the resume under the applicant's original filename", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    vi.spyOn(api, "getScholarshipApplication").mockResolvedValue({ ...application, resume_filename: "Résumé – Asha.pdf" });
    vi.spyOn(api, "downloadScholarshipResume").mockResolvedValue({
      blob: new Blob(["%PDF"], { type: "application/pdf" }),
      filename: "Résumé – Asha.pdf",
    });
    const saved = captureSavedNames();
    renderAt("/recruiter/scholarships/sch-1/applications/app-1", route);

    fireEvent.click(await screen.findByRole("button", { name: "Download resume" }));
    await waitFor(() => expect(saved).toEqual(["Résumé – Asha.pdf"]));
  });

  it("opens the PDF from its filename, with a download under the original name", async () => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    vi.spyOn(api, "getScholarshipApplication").mockResolvedValue(application);
    const download = vi.spyOn(api, "downloadScholarshipResume").mockResolvedValue({
      blob: new Blob(["%PDF"], { type: "application/pdf" }),
      filename: "asha.pdf",
    });
    const saved = captureSavedNames();
    renderAt("/recruiter/scholarships/sch-1/applications/app-1", route);

    fireEvent.click(await screen.findByRole("button", { name: "Open resume asha.pdf" }));
    const dialog = await screen.findByRole("dialog");
    expect(download).toHaveBeenCalledWith("sch-1", "app-1", "test-token");
    expect(await within(dialog).findByTitle("Resume preview")).toHaveAttribute("src", "blob:resume");

    fireEvent.click(within(dialog).getByRole("button", { name: "Download" }));
    expect(saved).toEqual(["asha.pdf"]);
  });

  it.each([
    [new ApiError("This applicant's resume file is missing from storage, so it can't be opened.", 404, "not_found")],
    [new ApiError("You don't have permission to do that.", 403, "forbidden")],
    [new ApiError("Your session has expired. Please sign in again.", 401, "unauthorized")],
  ])("explains a failed resume request (%s)", async (failure) => {
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    vi.spyOn(api, "getScholarshipApplication").mockResolvedValue(application);
    vi.spyOn(api, "downloadScholarshipResume").mockRejectedValue(failure);
    renderAt("/recruiter/scholarships/sch-1/applications/app-1", route);

    fireEvent.click(await screen.findByRole("button", { name: "Open resume asha.pdf" }));
    expect(await within(await screen.findByRole("dialog")).findByText(failure.message)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /close/i }));

    fireEvent.click(screen.getByRole("button", { name: "Download resume" }));
    expect(await screen.findByText(failure.message)).toBeInTheDocument();
  });

  it("redirects a notification link to the application's page", async () => {
    vi.spyOn(api, "findScholarshipApplication").mockResolvedValue(application);
    vi.spyOn(api, "getScholarship").mockResolvedValue(scholarship());
    vi.spyOn(api, "getScholarshipApplication").mockResolvedValue(application);
    renderAt(
      "/recruiter/scholarships/applications/app-1",
      <>
        <Route path="/recruiter/scholarships/applications/:applicationId" element={<ScholarshipApplicationRedirect />} />
        {route}
      </>,
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Asha Rao" })).toBeInTheDocument();
  });
});
