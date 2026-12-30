import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import type { PublicJobDetail } from "../../../types/careers";
import { ThemeProvider } from "../../theme/ThemeContext";
import * as careersApi from "../api";
import { JobDetailPage } from "../JobDetailPage";

const INTERNSHIP: PublicJobDetail = {
  id: "job-1",
  title: "Patent Research Intern",
  department: null,
  location: null,
  employment_type: "INTERNSHIP",
  openings_count: 1,
  created_at: "2026-12-01T00:00:00Z",
  description: "Support patent searches.",
  organization: { name: "Acme", slug: "acme", careers_contact_email: null },
};

const RESULT = {
  id: "app-1",
  job_title: "Patent Research Intern",
  candidate_email: "asha@example.com",
  confirmation_email_sent: true,
  confirmation_email_status: "SENT" as const,
  careers_contact_email: null,
  submitted_at: "2026-12-29T00:00:00Z",
};

const pdf = () => new File(["%PDF-1.4"], "asha.pdf", { type: "application/pdf" });

async function renderPage(job: PublicJobDetail = INTERNSHIP) {
  vi.spyOn(careersApi, "getOpenJob").mockResolvedValue(job);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <MemoryRouter initialEntries={["/org/acme/jobs/job-1"]}>
          <Routes>
            <Route path="/org/:slug/jobs/:jobId" element={<JobDetailPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { level: 1, name: job.title });
}

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: false, selector: "input" }), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

function fillContact() {
  fill("Full name", "Asha Rao");
  fill("Email address", "Asha@Example.com");
  fill("Mobile number", "98765 43210");
}

async function verifyEmail() {
  click("Send verification code");
  fireEvent.change(await screen.findByLabelText(/Verification code/), { target: { value: "123456" } });
  click("Verify email");
  await screen.findByText(/Email verified: asha@example.com/);
}

const attachResume = (file = pdf()) =>
  fireEvent.change(screen.getByLabelText(/^Resume/), { target: { files: [file] } });

const attachMarksheet = (file = new File(["%PDF-1.4"], "marks.pdf", { type: "application/pdf" })) =>
  fireEvent.change(screen.getByLabelText(/qualification marksheet/), { target: { files: [file] } });

async function attachDocuments() {
  attachMarksheet();
  await screen.findByText(/Marksheet accepted/);
  attachResume();
}

const labels = () =>
  [...(document.querySelector("form") as HTMLFormElement).querySelectorAll("label")].map((l) =>
    l.textContent?.replace(" *", ""),
  );
const submitButton = () => screen.queryByRole("button", { name: "Submit application" });
const CONTACT = ["Full name", "Email address", "Mobile number"];
const MARKSHEET = "Highest relevant qualification marksheet";
const check = () => vi.mocked(careersApi.checkInternshipMarksheet);
const requestCode = () => vi.mocked(careersApi.requestEmailCode);
const apply = () => vi.mocked(careersApi.applyForInternship);

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(careersApi, "checkApplicantStatus").mockResolvedValue({ already_applied: false });
  vi.spyOn(careersApi, "requestEmailCode").mockResolvedValue({
    expires_in_seconds: 600,
    resend_available_in_seconds: 60,
  });
  vi.spyOn(careersApi, "verifyEmailCode").mockResolvedValue({
    verification_token: "tok",
    expires_at: "2026-12-29T01:00:00Z",
  });
  vi.spyOn(careersApi, "checkInternshipMarksheet").mockResolvedValue({ accepted: true });
  vi.spyOn(careersApi, "applyForInternship").mockResolvedValue(RESULT);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("InternshipApplicationForm", () => {
  it("reveals each part once the one before it is done, on one page", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { name: "Apply for this internship" })).toBeInTheDocument();
    expect(labels()).toEqual(CONTACT);
    expect(screen.getByRole("button", { name: "Send verification code" })).toBeInTheDocument();
    expect(submitButton()).toBeNull();

    fillContact();
    await verifyEmail();
    expect(labels()).toEqual([...CONTACT, MARKSHEET]);
    expect(screen.getByLabelText(/qualification marksheet/)).toBeRequired();
    expect(document.querySelector("form")).toHaveTextContent(
      "Upload the marksheet for your highest qualification relevant to this internship. PDF, PNG or JPG, up to 5 MB.",
    );
    expect(submitButton()).toBeNull();

    // The resume waits for the server to accept the marksheet.
    let accept: (value: { accepted: boolean }) => void = () => {};
    check().mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
    attachMarksheet();
    expect(await screen.findByText(/checking your marksheet/)).toBeInTheDocument();
    expect(labels()).toEqual([...CONTACT, MARKSHEET]);
    accept({ accepted: true });
    await screen.findByText(/Marksheet accepted/);
    expect(labels()).toEqual([...CONTACT, MARKSHEET, "Resume"]);
    expect(screen.getByLabelText(/^Resume/)).toBeRequired();
    expect(screen.getByText("PDF only, up to 10 MB.")).toBeInTheDocument();
    expect(submitButton()).toBeNull();

    attachResume();
    expect(submitButton()).toBeEnabled();
    expect(screen.getByLabelText(/Full name/)).toHaveValue("Asha Rao");
    const [slug, jobId, auth, file] = check().mock.calls[0];
    expect([slug, jobId, file.name]).toEqual(["acme", "job-1", "marks.pdf"]);
    expect(auth).toEqual({ email: "asha@example.com", email_verification_token: "tok" });
  });

  it("leaves other roles on the step-by-step form", async () => {
    await renderPage({ ...INTERNSHIP, employment_type: "FULL_TIME" });

    expect(screen.getByRole("heading", { name: "Apply for this role" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Step 1 of 6/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit application" })).toBeNull();
  });

  it("verifies the email, submits once and confirms", async () => {
    await renderPage();
    fillContact();
    await verifyEmail();
    expect(requestCode()).toHaveBeenCalledWith("acme", "asha@example.com", "job-1");
    await attachDocuments();
    click("Submit application");
    fireEvent.submit(screen.getByLabelText(/Full name/).closest("form") as HTMLFormElement);

    expect(await screen.findByRole("heading", { name: "Application Submitted" })).toBeInTheDocument();
    expect(apply()).toHaveBeenCalledTimes(1);
    const [slug, jobId, applicant, files] = apply().mock.calls[0];
    expect([slug, jobId, files.resume.name, files.marksheet.name]).toEqual(["acme", "job-1", "asha.pdf", "marks.pdf"]);
    expect(applicant).toEqual({
      full_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+919876543210",
      email_verification_token: "tok",
    });
    expect(screen.getByRole("link", { name: "Back to Careers" })).toHaveAttribute(
      "href",
      "/org/acme?view=internships",
    );
  });

  it("won't submit while anything is missing", async () => {
    await renderPage();
    const form = document.querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);
    expect(await screen.findByText("Please fix 3 problems before continuing")).toBeInTheDocument();
    fillContact();
    fireEvent.submit(form);
    expect(await screen.findByText("Verify your email address before submitting.")).toBeInTheDocument();
    await verifyEmail();
    fireEvent.submit(form);
    await attachDocuments();
    fill("Full name", "");
    click("Submit application");
    await waitFor(() => expect(screen.getByLabelText(/Full name/)).toHaveAttribute("aria-invalid", "true"));
    expect(apply()).not.toHaveBeenCalled();
  });

  it("hides the documents when the verified email changes, and keeps them for the next verification", async () => {
    await renderPage();
    fillContact();
    await verifyEmail();
    await attachDocuments();
    fill("Email address", "other@example.com");

    expect(screen.queryByText(/Email verified/)).toBeNull();
    expect(labels()).toEqual(CONTACT);
    expect(submitButton()).toBeNull();
    fireEvent.submit(document.querySelector("form") as HTMLFormElement);
    expect(apply()).not.toHaveBeenCalled();

    vi.mocked(careersApi.verifyEmailCode).mockResolvedValue({
      verification_token: "tok-2",
      expires_at: "2026-12-29T01:00:00Z",
    });
    click("Send verification code");
    fireEvent.change(await screen.findByLabelText(/Verification code/), { target: { value: "654321" } });
    click("Verify email");
    await screen.findByText(/Email verified: other@example.com/);
    expect(screen.getByText("marks.pdf")).toBeInTheDocument();
    expect(screen.getByText("asha.pdf")).toBeInTheDocument();
    click("Submit application");
    await screen.findByRole("heading", { name: "Application Submitted" });
    expect(apply().mock.calls[0][2]).toMatchObject({
      email: "other@example.com",
      email_verification_token: "tok-2",
      full_name: "Asha Rao",
    });
  });

  it("shows a wrong code under the code field, and Enter there never submits the application", async () => {
    vi.mocked(careersApi.verifyEmailCode).mockRejectedValue(new ApiError("Incorrect code.", 422, "otp_incorrect"));
    await renderPage();
    fillContact();
    click("Send verification code");
    const input = await screen.findByLabelText(/Verification code/);
    fireEvent.change(input, { target: { value: "000000" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("Incorrect code.")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(apply()).not.toHaveBeenCalled();
  });

  it("stops someone who has already applied, by email or by mobile number", async () => {
    requestCode().mockRejectedValue(new ApiError("You have already applied.", 409, "already_applied"));
    await renderPage();
    fillContact();
    click("Send verification code");
    expect(await screen.findByText("You have already applied.")).toHaveAttribute(
      "id",
      `${screen.getByLabelText(/Email address/).id}-message`,
    );

    vi.mocked(careersApi.checkApplicantStatus).mockResolvedValue({ already_applied: true });
    requestCode().mockClear();
    click("Send verification code");
    await waitFor(() =>
      expect(screen.getByText("You have already applied.")).toHaveAttribute(
        "id",
        `${screen.getByLabelText(/Mobile number/).id}-message`,
      ),
    );
    expect(requestCode()).not.toHaveBeenCalled();
  });

  it("reports a duplicate found at submission and a mobile number in use", async () => {
    await renderPage();
    fillContact();
    await verifyEmail();
    await attachDocuments();
    apply().mockRejectedValueOnce(
      new ApiError("This mobile number is already registered.", 409, "phone_already_registered"),
    );
    click("Submit application");
    expect(await screen.findByText("This mobile number is already registered.")).toBeInTheDocument();
    // the attempt spent the verification
    await verifyEmail();

    apply().mockRejectedValueOnce(new ApiError("Already on file.", 409, "already_registered"));
    click("Submit application");
    expect(await screen.findByRole("heading", { name: "You've already applied" })).toBeInTheDocument();
  });

  it("refuses a resume that isn't a PDF, and keeps the form when the submission fails", async () => {
    await renderPage();
    fillContact();
    await verifyEmail();
    attachMarksheet();
    await screen.findByText(/Marksheet accepted/);
    attachResume(new File(["x"], "resume.docx"));
    expect(screen.getByText("Please upload your resume as a PDF file.")).toBeInTheDocument();
    expect(submitButton()).toBeNull();
    attachResume();
    apply().mockRejectedValueOnce(new ApiError("The connection was lost.", 0, "network_error"));
    click("Submit application");
    expect(await screen.findByText("The connection was lost.")).toBeInTheDocument();
    expect(screen.getByText("asha.pdf")).toBeInTheDocument();

    click("Submit application");
    expect(await screen.findByRole("heading", { name: "Application Submitted" })).toBeInTheDocument();
  });

  it("asks to verify again when the verification has expired", async () => {
    await renderPage();
    fillContact();
    await verifyEmail();
    await attachDocuments();
    apply().mockRejectedValueOnce(new ApiError("Expired.", 422, "email_not_verified"));
    click("Submit application");

    expect(await screen.findByText(/Your email verification has expired/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send verification code" })).toBeInTheDocument();
  });

  it("never shows a qualification from the JD in the form", async () => {
    await renderPage({ ...INTERNSHIP, eligibility_criteria: "B.Tech in VLSI" });
    fillContact();
    await verifyEmail();
    expect(document.querySelector("form")).not.toHaveTextContent(/Qualification for this internship|B\.Tech/);
  });

  it("keeps the resume hidden until an unrelated or invalid marksheet is replaced", async () => {
    await renderPage();
    fillContact();
    await verifyEmail();
    const message = "This file looks like an Aadhaar card, not a marksheet.";
    check().mockRejectedValueOnce(new ApiError(message, 422, "marksheet_unrelated_document"));
    attachMarksheet();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText("marks.pdf")).toBeNull();
    expect(labels()).toEqual([...CONTACT, MARKSHEET]);

    attachMarksheet(new File(["x"], "marks.docx"));
    expect(screen.getByText("The marksheet must be a PDF, PNG or JPG file.")).toBeInTheDocument();
    expect(check()).toHaveBeenCalledTimes(1);
    await attachDocuments();
    expect(submitButton()).toBeEnabled();

    // Removing it hides what follows; the resume is still there afterwards.
    click("Remove marks.pdf");
    expect(labels()).toEqual([...CONTACT, MARKSHEET]);
    expect(submitButton()).toBeNull();
    attachMarksheet();
    await screen.findByText(/Marksheet accepted/);
    expect(screen.getByText("asha.pdf")).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });

  it("offers another try when the marksheet upload fails", async () => {
    await renderPage();
    fillContact();
    await verifyEmail();
    check().mockRejectedValueOnce(new ApiError("The connection was lost.", 0, "network_error"));
    attachMarksheet();
    expect(await screen.findByText("The connection was lost.")).toBeInTheDocument();
    expect(screen.getByText("marks.pdf")).toBeInTheDocument();
    expect(labels()).not.toContain("Resume");
    click("Try the upload again");
    expect(await screen.findByText(/Marksheet accepted/)).toBeInTheDocument();
    expect(screen.queryByText("The connection was lost.")).toBeNull();
  });

  it("goes back to the marksheet when the submission refuses it", async () => {
    await renderPage();
    fillContact();
    await verifyEmail();
    await attachDocuments();
    apply().mockRejectedValueOnce(new ApiError("Not a marksheet.", 422, "marksheet_unrelated_document"));
    click("Submit application");
    expect(await screen.findByText("Not a marksheet.")).toBeInTheDocument();
    expect(labels()).toEqual([...CONTACT, MARKSHEET]);
    expect(submitButton()).toBeNull();
  });
});
