import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type { CandidateResponse } from "../../../types/recruitment";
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
} as CandidateResponse;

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
});
