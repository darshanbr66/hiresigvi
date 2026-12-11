import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type { ProgramSummary } from "../../../types/program";
import * as api from "./api";
import { ProgramsPage } from "./ProgramsPage";

const auth = vi.hoisted(() => ({ roles: ["RECRUITER"] as string[] }));

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ accessToken: "test-token", user: { roles: auth.roles } }),
}));

function program(overrides: Partial<ProgramSummary> = {}): ProgramSummary {
  return {
    id: "prog-1",
    title: "Paid Training Program",
    status: "DRAFT",
    training_duration_options: [6],
    application_opens_at: null,
    application_closes_at: null,
    enrollment_count: 0,
    capacity: null,
    tracks_internship: false,
    created_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={["/recruiter/programs"]}>
          <Routes>
            <Route path="/recruiter/programs" element={<ProgramsPage />} />
            <Route path="/recruiter/programs/:programId" element={<p>program detail</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

async function openDeleteFor(title: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Actions for "${title}"` }));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Delete" }));
  return screen.findByRole("alertdialog");
}

beforeEach(() => {
  vi.restoreAllMocks();
  auth.roles = ["RECRUITER"];
});

describe("ProgramsPage — deleting", () => {
  it("confirms, deletes, refreshes the list and reports success", async () => {
    const list = vi
      .spyOn(api, "listPrograms")
      .mockResolvedValueOnce([program(), program({ id: "prog-2", title: "Kept Program" })])
      .mockResolvedValue([program({ id: "prog-2", title: "Kept Program" })]);
    const remove = vi.spyOn(api, "deleteProgram").mockResolvedValue(undefined);

    renderPage();
    const dialog = await openDeleteFor("Paid Training Program");

    expect(
      within(dialog).getByText("Are you sure you want to delete this program? This action cannot be undone."),
    ).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete program" }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith("prog-1", "test-token"));
    expect(await screen.findByText('Program "Paid Training Program" was deleted.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("link", { name: "Paid Training Program" })).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Kept Program" })).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("opening the menu doesn't open the program", async () => {
    vi.spyOn(api, "listPrograms").mockResolvedValue([program()]);
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: 'Actions for "Paid Training Program"' }));

    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.queryByText("program detail")).not.toBeInTheDocument();
  });

  it("explains a refusal and keeps the program listed", async () => {
    vi.spyOn(api, "listPrograms").mockResolvedValue([program({ status: "CLOSED", enrollment_count: 2 })]);
    const reason =
      "This program can't be deleted: 2 candidate applications were made to it. " +
      "Archive it instead: archiving keeps these records.";
    vi.spyOn(api, "deleteProgram").mockRejectedValue(new ApiError(reason, 409, "program_delete_blocked"));

    renderPage();
    const dialog = await openDeleteFor("Paid Training Program");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete program" }));

    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Paid Training Program" })).toBeInTheDocument();
  });

  it("offers no actions column to a read-only role", async () => {
    auth.roles = ["HIRING_MANAGER"];
    vi.spyOn(api, "listPrograms").mockResolvedValue([program()]);

    renderPage();

    expect(await screen.findByRole("link", { name: "Paid Training Program" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Actions for/ })).not.toBeInTheDocument();
  });
});
