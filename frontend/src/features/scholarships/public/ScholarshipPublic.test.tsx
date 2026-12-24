import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import type { PublicScholarshipView } from "../../../types/scholarship";
import * as careersApi from "../../careers/api";
import { ThemeProvider } from "../../theme/ThemeContext";
import * as api from "../api";
import { ScholarshipApplyPage } from "./ScholarshipApplyPage";
import { ScholarshipFindApplicationPage, ScholarshipStatusPage } from "./ScholarshipStatusPage";

function view(overrides: Partial<PublicScholarshipView> = {}): PublicScholarshipView {
  return {
    id: "sch-1",
    title: "Research Scholarship",
    description: "Support for research.",
    eligible_education_levels: ["MTECH", "PHD"],
    eligible_study_years: [1, 2],
    max_amount: "150000.00",
    currency: "INR",
    award_frequency: "ANNUALLY",
    opens_at: "2026-12-01T00:00:00Z",
    closes_at: "2027-01-31T18:29:59Z",
    terms: "You commit to the program terms.",
    accepting_applications: true,
    availability: "OPEN",
    terms_version: 2,
    not_accepting_reason: null,
    organization_name: "Acme Corp",
    organization_slug: "acme",
    careers_contact_email: null,
    ...overrides,
  };
}

function renderAt(url: string, routes: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>{routes}</Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

const applyRoute = <Route path="/org/:slug/scholarship/apply/:scholarshipId" element={<ScholarshipApplyPage />} />;

beforeEach(() => {
  vi.spyOn(careersApi, "getPublicOrganization").mockResolvedValue({
    name: "Acme Corp",
    slug: "acme",
    careers_contact_email: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function verifyEmail() {
  fireEvent.change(await screen.findByLabelText(/Full name/), { target: { value: "Asha Rao" } });
  fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "asha@example.test" } });
  fireEvent.change(screen.getByLabelText(/Mobile number/), { target: { value: "98765 43210" } });
  fireEvent.click(screen.getByRole("button", { name: /Continue & verify email/ }));
  fireEvent.change(await screen.findByLabelText(/Verification code/), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
  await screen.findByLabelText(/Current education level/);
}

describe("ScholarshipApplyPage", () => {
  it("verifies the email, then submits the declaration, PDF resume and accepted terms version", async () => {
    vi.spyOn(api, "getPublicScholarship").mockResolvedValue(view());
    const request = vi.spyOn(api, "requestScholarshipEmailCode").mockResolvedValue({
      expires_in_seconds: 600,
      resend_available_in_seconds: 0,
    });
    vi.spyOn(api, "verifyScholarshipEmailCode").mockResolvedValue({
      verification_token: "vtok",
      expires_at: "2026-12-10T12:00:00Z",
    });
    const apply = vi.spyOn(api, "applyForScholarship").mockResolvedValue({
      id: "app-1",
      scholarship_title: "Research Scholarship",
      submitted_at: "2026-12-10T10:00:00Z",
      tracking_token: "track-123",
      confirmation_email_status: "SENT",
      careers_contact_email: null,
    });
    renderAt("/org/acme/scholarship/apply/sch-1", applyRoute);

    await verifyEmail();
    expect(request).toHaveBeenCalledWith("sch-1", "asha@example.test");

    // Only the scholarship's eligible levels and years are offered.
    const levels = within(screen.getByLabelText(/Current education level/)).getAllByRole("option");
    expect(levels.map((o) => o.textContent)).toEqual(["Choose…", "M.Tech", "PhD"]);

    // Submit stays disabled until the terms are accepted, and again if they're unticked.
    const submitButton = screen.getByRole("button", { name: "Submit application" });
    const acceptBox = screen.getByLabelText(/I have read and accept/);
    expect(submitButton).toBeDisabled();
    fireEvent.click(acceptBox);
    expect(submitButton).toBeEnabled();
    fireEvent.click(acceptBox);
    expect(submitButton).toBeDisabled();
    fireEvent.click(submitButton);
    expect(apply).not.toHaveBeenCalled();

    // With the terms accepted, submitting incomplete shows what's missing and sends nothing.
    fireEvent.click(acceptBox);
    fireEvent.click(submitButton);
    expect(await screen.findByText("Choose your current education level.")).toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Current education level/), { target: { value: "MTECH" } });
    fireEvent.change(screen.getByLabelText(/Current year of study/), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText(/College or university/), { target: { value: "IIT Test" } });
    fireEvent.change(screen.getByLabelText(/Specialization/), { target: { value: "VLSI" } });
    const pdf = new File(["%PDF-1.4"], "resume.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText(/Resume/), { target: { files: [pdf] } });
    expect(screen.getByText("You commit to the program terms.")).toBeInTheDocument();
    expect(acceptBox).toBeChecked();
    fireEvent.click(submitButton);

    expect(await screen.findByText("Application submitted")).toBeInTheDocument();
    expect(apply).toHaveBeenCalledWith(
      "sch-1",
      {
        full_name: "Asha Rao",
        email: "asha@example.test",
        phone: "+919876543210",
        education_level: "MTECH",
        study_year: 1,
        institution_name: "IIT Test",
        specialization: "VLSI",
        terms_version: 2,
        terms_accepted: true,
        verification_token: "vtok",
      },
      pdf,
      expect.any(Function),
    );
    expect(screen.getByRole("link", { name: /Check my application status/ })).toHaveAttribute(
      "href",
      "/org/acme/scholarship/applications/track-123",
    );
  });

  it("refuses a non-PDF resume before upload", async () => {
    vi.spyOn(api, "getPublicScholarship").mockResolvedValue(view());
    vi.spyOn(api, "requestScholarshipEmailCode").mockResolvedValue({ expires_in_seconds: 600, resend_available_in_seconds: 0 });
    vi.spyOn(api, "verifyScholarshipEmailCode").mockResolvedValue({ verification_token: "v", expires_at: "x" });
    const apply = vi.spyOn(api, "applyForScholarship");
    renderAt("/org/acme/scholarship/apply/sch-1", applyRoute);

    await verifyEmail();
    fireEvent.change(screen.getByLabelText(/Resume/), {
      target: { files: [new File(["x"], "resume.docx", { type: "application/msword" })] },
    });
    fireEvent.click(screen.getByLabelText(/I have read and accept/));
    fireEvent.click(screen.getByRole("button", { name: "Submit application" }));
    expect(await screen.findByText("Please upload your resume as a PDF file.")).toBeInTheDocument();
    expect(apply).not.toHaveBeenCalled();
  });

  it("moves on to the code step when a code was just sent (e.g. after a reload)", async () => {
    vi.spyOn(api, "getPublicScholarship").mockResolvedValue(view());
    vi.spyOn(api, "requestScholarshipEmailCode").mockRejectedValue(
      new ApiError("Please wait 42 seconds before requesting a new code.", 429, "otp_resend_throttled", [], null, {
        serverMessage: "Please wait 42 seconds before requesting a new code.",
        // The API's Retry-After header, as apiClient reads it.
        retryAfterSeconds: 42,
      }),
    );
    renderAt("/org/acme/scholarship/apply/sch-1", applyRoute);

    fireEvent.change(await screen.findByLabelText(/Full name/), { target: { value: "Asha Rao" } });
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "asha@example.test" } });
    fireEvent.change(screen.getByLabelText(/Mobile number/), { target: { value: "98765 43210" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue & verify email/ }));

    expect(await screen.findByLabelText(/Verification code/)).toBeInTheDocument();
    // Not a failure: an informational note, not a red alert.
    const note = screen.getByText(/A code was sent to this address moments ago/).closest(".alert");
    expect(note).toHaveClass("alert-info");
    expect(note).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Resend code in 4[12]s/ })).toBeDisabled();
  });

  it("redirects to the scholarship's own organization address", async () => {
    vi.spyOn(api, "getPublicScholarship").mockResolvedValue(view({ organization_slug: "acme" }));
    renderAt(
      "/org/other-org/scholarship/apply/sch-1",
      <>
        {applyRoute}
      </>,
    );
    // Rendered again under /org/acme/…: the page loads normally there.
    expect(await screen.findByRole("heading", { name: "Apply for Research Scholarship" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Back to scholarships/ })).toHaveAttribute("href", "/org/acme/scholarship");
  });

  it("shows the server's reason when the scholarship isn't accepting applications", async () => {
    vi.spyOn(api, "getPublicScholarship").mockResolvedValue(
      view({
        accepting_applications: false,
        availability: "CLOSED",
        not_accepting_reason: "Applications for this scholarship are closed.",
      }),
    );
    renderAt("/org/acme/scholarship/apply/sch-1", applyRoute);

    expect(await screen.findByText("Applications for this scholarship are closed.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Full name/)).not.toBeInTheDocument();
  });
});

describe("ScholarshipStatusPage", () => {
  const route = <Route path="/org/:slug/scholarship/applications/:token" element={<ScholarshipStatusPage />} />;

  it("shows the applicant's status from the private link", async () => {
    const get = vi.spyOn(api, "getScholarshipApplicationStatus").mockResolvedValue({
      scholarship_id: "sch-1",
      scholarship_title: "Research Scholarship",
      organization_name: "Acme Corp",
      organization_slug: "acme",
      applicant_name: "Asha Rao",
      status: "UNDER_REVIEW",
      submitted_at: "2026-12-10T10:00:00Z",
      terms_version_accepted: 2,
      careers_contact_email: null,
    });
    renderAt("/org/acme/scholarship/applications/track-123", route);

    expect(await screen.findByRole("heading", { name: /Asha Rao, your application is: Under review/ })).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("track-123");
    expect(screen.getByText("Acme Corp is reviewing your application.")).toBeInTheDocument();
    // Narrow screens hide the step labels; the caption names the step.
    expect(screen.getByText(/Step 2 of 3/)).toBeInTheDocument();
  });

  it("offers a new link when the token is unknown or replaced", async () => {
    vi.spyOn(api, "getScholarshipApplicationStatus").mockRejectedValue(new ApiError("Not found", 404, "not_found"));
    renderAt("/org/acme/scholarship/applications/old", route);

    expect(await screen.findByText("This link isn't valid")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Get a new link/ })).toHaveAttribute("href", "/org/acme/scholarship/applications");
  });
});

describe("ScholarshipFindApplicationPage", () => {
  it("replaces the tracking link only after the emailed code is verified", async () => {
    const request = vi.spyOn(api, "requestTrackingLinkCode").mockResolvedValue(undefined);
    const verify = vi.spyOn(api, "verifyTrackingLinkCode").mockResolvedValue({
      links: [{ scholarship_id: "sch-1", scholarship_title: "Research Scholarship", tracking_token: "new-tok" }],
    });
    renderAt(
      "/org/acme/scholarship/applications",
      <Route path="/org/:slug/scholarship/applications" element={<ScholarshipFindApplicationPage />} />,
    );

    expect(await screen.findByText("Acme Corp Scholarship Program")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "asha@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    await waitFor(() => expect(request).toHaveBeenCalledWith("acme", "asha@example.test"));
    expect(await screen.findByText(/Your existing link keeps working/)).toBeInTheDocument();
    expect(verify).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Verification code/), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Get my link" }));
    expect(await screen.findByRole("link", { name: "Research Scholarship" })).toHaveAttribute(
      "href",
      "/org/acme/scholarship/applications/new-tok",
    );
    expect(verify).toHaveBeenCalledWith("acme", "asha@example.test", "654321");
  });
});

describe("requestTrackingLinkCode", () => {
  it("treats the empty 202 body as success", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));
    await expect(api.requestTrackingLinkCode("acme", "a@example.test")).resolves.toBeUndefined();
  });

  it("still reports API errors", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "rate_limited", message: "Slow down", request_id: null } }), {
        status: 429,
      }),
    );
    await expect(api.requestTrackingLinkCode("acme", "a@example.test")).rejects.toBeInstanceOf(ApiError);
  });
});
