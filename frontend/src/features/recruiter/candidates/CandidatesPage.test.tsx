import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type { CandidateListItem, CandidateListPage } from "../../../types/recruitment";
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

/** The server's side of GET /recruiter/candidates?page=…: newest-first rows
 * already in `rows`; every search word must appear in the name (enough to
 * tell server search from on-screen filtering). */
function serve(rows: CandidateListItem[]) {
  return vi
    .spyOn(candidatesApi, "listCandidatesPage")
    .mockImplementation(async ({ page, pageSize, q }): Promise<CandidateListPage> => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const matches = rows.filter((row) => words.every((word) => row.full_name.toLowerCase().includes(word)));
      return {
        items: matches.slice((page - 1) * pageSize, page * pageSize),
        total: matches.length,
        page,
        page_size: pageSize,
      };
    });
}

function people(count: number): CandidateListItem[] {
  return Array.from({ length: count }, (_, n) => ({
    ...candidate,
    id: `cand-${n + 1}`,
    email: `person${n + 1}@example.com`,
    full_name: `Person ${String(n + 1).padStart(2, "0")}`,
  }));
}

function LocationProbe() {
  return <output data-testid="location">{useLocation().search}</output>;
}

function renderPage(url = "/recruiter/candidates") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[url]}>
          <LocationProbe />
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
    serve([candidate]);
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
    serve([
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
    serve([{ ...candidate, phone: null, current_title: null, current_company: null, skills: [] }]);
    renderPage();

    const row = (await screen.findByText("Priya Candidate")).closest("tr")!;
    expect(row.querySelector(".skill-badge")).toBeNull();
    expect(row.querySelector(".cell-contact .cell-sub")).toBeNull();
    expect(row.querySelector(".cell-role")).toHaveTextContent("—");
  });

  it("shows ten candidates per page with the range and total, and pages through them", async () => {
    const list = serve(people(23));
    renderPage();

    expect(await screen.findByText("Person 01")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(11); // header + 10
    expect(screen.queryByText("Person 11")).toBeNull();
    expect(screen.getByText("Showing 1–10 of 23 candidates")).toBeInTheDocument();
    expect(list).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, q: "" }, "test-token");

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Person 11")).toBeInTheDocument();
    expect(screen.getByText("Showing 11–20 of 23 candidates")).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("?page=2");
    // Row numbers continue across pages.
    expect(screen.getByText("Person 11").closest("tr")!.querySelector("td")).toHaveTextContent("11");

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Person 23")).toBeInTheDocument();
    expect(screen.getByText("Showing 21–23 of 23 candidates")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(await screen.findByText("Person 11")).toBeInTheDocument();
  });

  it("opens on the page and search in the URL", async () => {
    const list = serve(people(30));
    renderPage("/recruiter/candidates?q=person&page=3");

    expect(await screen.findByText("Person 21")).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith({ page: 3, pageSize: 10, q: "person" }, "test-token");
    expect(screen.getByRole("textbox", { name: "Search candidates" })).toHaveValue("person");
    expect(screen.getByText("Showing 21–30 of 30 candidates")).toBeInTheDocument();
  });

  it("searches on the server across every candidate and starts again from page 1", async () => {
    const rows = people(25);
    rows[22] = { ...rows[22], full_name: "Zara Quill" }; // on page 3 unfiltered
    const list = serve(rows);
    renderPage("/recruiter/candidates?page=2");
    await screen.findByText("Person 11");

    fireEvent.change(screen.getByRole("textbox", { name: "Search candidates" }), {
      target: { value: "  quill " },
    });
    // One request when typing pauses, from page 1, with the trimmed search.
    expect(await screen.findByText("Zara Quill")).toBeInTheDocument();
    expect(list).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, q: "quill" }, "test-token");
    expect(screen.getByTestId("location")).toHaveTextContent("?q=quill");
    expect(screen.getByText("Showing 1–1 of 1 candidate")).toBeInTheDocument();
    expect(screen.queryByText("Person 11")).toBeNull();
  });

  it("shows the server's results as they are, without filtering them again", async () => {
    // A match on a field the page can't see (e.g. a skill on another page)
    // is the server's call.
    vi.spyOn(candidatesApi, "listCandidatesPage").mockResolvedValue({
      items: [{ ...candidate, full_name: "Ravi Other" }],
      total: 1,
      page: 1,
      page_size: 10,
    });
    renderPage("/recruiter/candidates?q=kubernetes");
    expect(await screen.findByText("Ravi Other")).toBeInTheDocument();
  });

  it("says when nothing matches, keeping the search box", async () => {
    serve(people(3));
    renderPage("/recruiter/candidates?q=nobody");
    expect(await screen.findByText("No candidates match “nobody”.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Search candidates" })).toHaveValue("nobody");
    expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
  });

  it("shows the empty state when there are no candidates at all", async () => {
    serve([]);
    renderPage();
    expect(await screen.findByText("No candidates yet")).toBeInTheDocument();
  });

  it("moves to the last real page when the URL's page no longer exists", async () => {
    const list = serve(people(12));
    renderPage("/recruiter/candidates?page=9");
    expect(await screen.findByText("Person 11")).toBeInTheDocument();
    expect(list).toHaveBeenLastCalledWith({ page: 2, pageSize: 10, q: "" }, "test-token");
    expect(screen.getByTestId("location")).toHaveTextContent("?page=2");
  });
});
