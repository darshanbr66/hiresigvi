import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type { CandidateListItem } from "../../../types/recruitment";
import * as jobsApi from "../jobs/api";
import * as candidatesApi from "./api";
import { CandidatesPage } from "./CandidatesPage";

const auth = vi.hoisted(() => ({ roles: ["RECRUITER"] as string[] }));
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ accessToken: "test-token", user: { roles: auth.roles } }),
}));

const candidate = {
  id: "cand-1",
  organization_id: "org-1",
  email: "priya@example.com",
  full_name: "Priya Candidate",
  phone: "+919876543210",
  location: "Chennai",
  current_title: "Software Engineer",
  years_experience: 3,
  source: "PORTAL",
  deleted_at: null,
  current_company: null,
  skills: [],
} as unknown as CandidateListItem;

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={["/recruiter/candidates"]}>
          <Routes>
            <Route path="/recruiter/candidates" element={<CandidatesPage />} />
            <Route path="/recruiter/candidates/:id" element={<p>Candidate detail page</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe("CandidatesPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(candidatesApi, "listCandidates").mockResolvedValue([candidate]);
    vi.spyOn(jobsApi, "listJobs").mockResolvedValue([]);
  });

  it("lists candidates and offers Reapply Permission to recruiters", async () => {
    auth.roles = ["RECRUITER"];
    renderPage();

    expect(await screen.findByText("Priya Candidate")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Reapply Permission" })).toBeInTheDocument();
  });

  it("hides Reapply Permission from roles that can't grant it", async () => {
    auth.roles = ["INTERVIEWER"];
    renderPage();

    expect(await screen.findByText("Priya Candidate")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Reapply Permission" })).not.toBeInTheDocument();
  });

  it("deletes from the row's actions menu, through the reason dialog, without opening the row", async () => {
    auth.roles = ["RECRUITER"];
    const deleteSpy = vi.spyOn(candidatesApi, "deleteCandidate").mockResolvedValue(undefined as never);
    renderPage();
    await screen.findByText("Priya Candidate");
    // no Delete button in the row until the menu is opened
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Actions for Priya Candidate" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    const dialog = await screen.findByRole("dialog", { name: "Delete candidate" });
    expect(screen.queryByText("Candidate detail page")).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Duplicate record" } });
    fireEvent.submit(dialog.querySelector("form")!);
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith("cand-1", "Duplicate record", "test-token"));
  });

  it("shows contact, current role and key skills in one compact row", async () => {
    vi.spyOn(candidatesApi, "listCandidates").mockResolvedValue([
      {
        ...candidate,
        current_company: "Acme Corp",
        skills: ["Python", "React", "SQL", "Docker", "AWS"],
      },
    ]);
    renderPage();

    const row = (await screen.findByText("Priya Candidate")).closest("tr")!;
    const cells = within(row);
    expect(cells.getByText("priya@example.com")).toBeInTheDocument();
    expect(cells.getByText("+919876543210")).toBeInTheDocument();
    expect(cells.getByText("Software Engineer")).toBeInTheDocument();
    expect(cells.getByText("Acme Corp")).toBeInTheDocument();
    expect(cells.getByText("3 yrs")).toBeInTheDocument();
    // Three skills inline; the other two collapse into "+2".
    for (const skill of ["Python", "React", "SQL"]) expect(cells.getByText(skill)).toBeInTheDocument();
    expect(cells.queryByText("Docker")).toBeNull();
    expect(cells.getByLabelText("2 more skills: Docker, AWS")).toHaveTextContent("+2");
    expect(row.querySelector(".skill-badges")).toHaveAttribute(
      "title",
      "Python, React, SQL, Docker, AWS",
    );
  });

  it("renders no badges or sub-lines for data that isn't there", async () => {
    vi.spyOn(candidatesApi, "listCandidates").mockResolvedValue([
      { ...candidate, phone: null, current_title: null, current_company: null, skills: [] },
    ]);
    renderPage();

    const row = (await screen.findByText("Priya Candidate")).closest("tr")!;
    expect(row.querySelector(".skill-badge")).toBeNull();
    expect(row.querySelector(".cell-contact .cell-sub")).toBeNull();
    expect(row.querySelector(".cell-role")).toHaveTextContent("—");
  });

  it("finds candidates by skill or company", async () => {
    vi.spyOn(candidatesApi, "listCandidates").mockResolvedValue([
      { ...candidate, current_company: "Acme Corp", skills: ["Kubernetes"] },
      { ...candidate, id: "cand-2", full_name: "Ravi Other", email: "ravi@example.com", skills: ["Java"] },
    ]);
    renderPage();
    await screen.findByText("Priya Candidate");
    const search = screen.getByPlaceholderText(/Search by name/);

    fireEvent.change(search, { target: { value: "kuber" } });
    expect(screen.getByText("Priya Candidate")).toBeInTheDocument();
    expect(screen.queryByText("Ravi Other")).toBeNull();

    fireEvent.change(search, { target: { value: "acme" } });
    expect(screen.queryByText("Ravi Other")).toBeNull();

    fireEvent.change(search, { target: { value: "java" } });
    expect(screen.getByText("Ravi Other")).toBeInTheDocument();
    expect(screen.queryByText("Priya Candidate")).toBeNull();
  });
});
