import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import type { PublicJobSummary } from "../../../types/careers";
import { ThemeProvider } from "../../theme/ThemeContext";
import * as careersApi from "../api";
import { CareersPage } from "../CareersPage";
import {
  EMPTY_FILTERS,
  INTERNSHIPS_PAGE_SIZE,
  filterInternships,
  filterOptions,
  internshipSummary,
  sortInternships,
} from "./internshipListing";

function job(overrides: Partial<PublicJobSummary>): PublicJobSummary {
  return {
    id: "job",
    title: "Intern",
    department: null,
    location: null,
    employment_type: "INTERNSHIP",
    openings_count: 1,
    created_at: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

const PAID = job({
  id: "paid",
  title: "Patent Research Intern",
  department: "Research",
  location: "Bengaluru",
  work_mode: "ON_SITE",
  duration_months: 6,
  is_paid: true,
  compensation_min: "10000",
  compensation_max: "15000",
  compensation_currency: "INR",
  compensation_period: "MONTHLY",
  openings_count: 3,
  created_at: "2026-12-10T00:00:00Z",
});

const UNPAID = job({
  id: "unpaid",
  title: "Drafting Intern",
  department: "Drafting",
  location: "Remote",
  work_mode: "REMOTE",
  duration_months: 3,
  is_paid: false,
  created_at: "2026-12-01T00:00:00Z",
});

/** Nothing optional published: the card shows only title and organization. */
const BARE = job({ id: "bare", title: "Illustration Intern", openings_count: 0, created_at: "2026-11-20T00:00:00Z" });

const FULL_TIME = job({ id: "ft", title: "Patent Analyst", employment_type: "FULL_TIME" });

function renderAt(url: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/org/:slug" element={<CareersPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

/** The hero's summary as [label, value] pairs. */
const factsIn = (glance: HTMLElement) =>
  [...glance.querySelectorAll(".intern-hero-fact")].map((f) => [
    f.querySelector("dt")?.textContent,
    f.querySelector("dd")?.textContent,
  ]);

beforeEach(() => {
  vi.spyOn(careersApi, "getPublicOrganization").mockResolvedValue({
    name: "Zodiac Patent",
    slug: "zodiac-patent",
    careers_contact_email: null,
  });
  vi.spyOn(careersApi, "listPublicPrograms").mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const mockJobs = (jobs: PublicJobSummary[]) => vi.spyOn(careersApi, "listOpenJobs").mockResolvedValue(jobs);
const cardFor = async (title: string) =>
  (await screen.findByRole("heading", { level: 2, name: title })).closest("article") as HTMLElement;

describe("Internships view", () => {
  it("has its own hero with facts computed from the published internships", async () => {
    mockJobs([PAID, UNPAID, FULL_TIME]);
    renderAt("/org/zodiac-patent?view=internships");

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Internship Opportunities");
    const glance = await screen.findByRole("complementary", { name: "Internships at a glance" });
    expect(factsIn(glance)).toEqual([
      ["Open internships", "2"],
      ["Paid internships", "1"],
      ["Duration", "3–6 months"],
      ["Work modes", "On-site · Remote"],
    ]);
  });

  it("updates the summary when the published internships change, not when they are filtered", async () => {
    const list = mockJobs([PAID, UNPAID]);
    const queryClient = renderAt("/org/zodiac-patent?view=internships");
    const glance = await screen.findByRole("complementary", { name: "Internships at a glance" });
    const counts = () => factsIn(glance).slice(0, 2);
    expect(counts()).toEqual([["Open internships", "2"], ["Paid internships", "1"]]);

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "drafting" } });
    expect(screen.queryByRole("heading", { level: 2, name: "Patent Research Intern" })).toBeNull();
    expect(counts()).toEqual([["Open internships", "2"], ["Paid internships", "1"]]);

    // two more published, one of them paid
    list.mockResolvedValue([PAID, UNPAID, { ...PAID, id: "paid-2" }, BARE, FULL_TIME]);
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(counts()).toEqual([["Open internships", "4"], ["Paid internships", "2"]]));

    // the paid ones closed
    list.mockResolvedValue([UNPAID]);
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(counts()).toEqual([["Open internships", "1"], ["Paid internships", "0"]]));
  });

  it("lists internships only, newest first, each with the details that were published", async () => {
    mockJobs([UNPAID, FULL_TIME, PAID]);
    renderAt("/org/zodiac-patent?view=internships");

    const list = await screen.findByRole("list", { name: "Open internships" });
    expect(
      within(list)
        .getAllByRole("heading", { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(["Patent Research Intern", "Drafting Intern"]);
    expect(screen.queryByText("Patent Analyst")).toBeNull();

    const paid = await cardFor("Patent Research Intern");
    expect(paid).toHaveTextContent("Research");
    expect(paid).toHaveTextContent("Zodiac Patent");
    expect(within(paid).getByText("Paid")).toBeInTheDocument();
    const details = within(paid).getByRole("list", { name: "Internship details" });
    expect(
      within(details)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Bengaluru", "6 months", "On-site", "3 openings"]);
    // the stipend is on the internship's own page only
    expect(paid).not.toHaveTextContent(/stipend|INR|10,000|15,000|per month/i);

    const unpaid = await cardFor("Drafting Intern");
    expect(within(unpaid).getByText("Unpaid")).toBeInTheDocument();
    expect(unpaid).not.toHaveTextContent("Stipend");
  });

  it("invents nothing for an internship with no optional details", async () => {
    mockJobs([BARE]);
    renderAt("/org/zodiac-patent?view=internships");

    const card = await cardFor("Illustration Intern");
    expect(card.querySelector(".intern-card-kicker")).toHaveTextContent("Internship");
    expect(within(card).queryByRole("list", { name: "Internship details" })?.children).toHaveLength(0);
    expect(card).not.toHaveTextContent(/Paid|Unpaid|Stipend|month/);
    // no filter can narrow a single listing with no details
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("opens the existing job page for View details and its application form for Apply now", async () => {
    mockJobs([PAID]);
    renderAt("/org/zodiac-patent?view=internships");

    const card = await cardFor("Patent Research Intern");
    expect(within(card).getByRole("link", { name: "Patent Research Intern" })).toHaveAttribute(
      "href",
      "/org/zodiac-patent/jobs/paid",
    );
    expect(within(card).getByRole("link", { name: "View details: Patent Research Intern" })).toHaveAttribute(
      "href",
      "/org/zodiac-patent/jobs/paid",
    );
    expect(within(card).getByRole("link", { name: "Apply now: Patent Research Intern" })).toHaveAttribute(
      "href",
      "/org/zodiac-patent/jobs/paid#apply",
    );
  });

  it("searches title, team and location, and says when nothing matches", async () => {
    mockJobs([PAID, UNPAID]);
    renderAt("/org/zodiac-patent?view=internships");

    const search = await screen.findByRole("searchbox", { name: "Search internships" });
    fireEvent.change(search, { target: { value: "drafting" } });
    expect(screen.getByText("1 of 2 internships")).toBeInTheDocument();
    expect(screen.queryByText("Patent Research Intern")).toBeNull();

    fireEvent.change(search, { target: { value: "bengaluru" } });
    expect(screen.getByText("Patent Research Intern")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "trademark" } });
    expect(screen.getByText("No internships match your search")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("2 internships")).toBeInTheDocument();
    expect(search).toHaveValue("");
  });

  it("offers only filters the listings can answer, and applies them", async () => {
    mockJobs([PAID, UNPAID]);
    renderAt("/org/zodiac-patent?view=internships");

    const mode = await screen.findByRole("combobox", { name: "Work mode" });
    expect([...mode.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Any", "On-site", "Remote"]);
    const duration = screen.getByRole("combobox", { name: "Duration" });
    expect([...duration.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Any", "3 months", "6 months"]);

    fireEvent.change(screen.getByRole("combobox", { name: "Pay" }), { target: { value: "unpaid" } });
    expect(screen.getByText("Drafting Intern")).toBeInTheDocument();
    expect(screen.queryByText("Patent Research Intern")).toBeNull();

    fireEvent.change(duration, { target: { value: "6" } });
    expect(screen.getByText("No internships match your search")).toBeInTheDocument();
  });

  it("pages a long list", async () => {
    const many = Array.from({ length: INTERNSHIPS_PAGE_SIZE + 2 }, (_, i) =>
      job({
        id: `i${i}`,
        title: `Intern ${String(i).padStart(2, "0")}`,
        created_at: `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
      }),
    );
    mockJobs(many);
    renderAt("/org/zodiac-patent?view=internships");

    const list = await screen.findByRole("list", { name: "Open internships" });
    expect(list.children).toHaveLength(INTERNSHIPS_PAGE_SIZE);
    expect(screen.getByText(`Showing 1–${INTERNSHIPS_PAGE_SIZE} of ${many.length} internships`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByRole("list", { name: "Open internships" }).children).toHaveLength(2);
  });

  it("shows an honest empty state with a way to open roles, and the application steps", async () => {
    mockJobs([FULL_TIME]);
    renderAt("/org/zodiac-patent?view=internships");

    expect(await screen.findByText("No internships open right now")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View open roles" })).toHaveAttribute(
      "href",
      "/org/zodiac-patent?view=jobs",
    );
    expect(screen.queryByRole("complementary", { name: "Internships at a glance" })).toBeNull();
    const steps = screen.getByRole("region", { name: "How to apply" });
    expect(
      within(steps)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(["Choose an internship", "Verify your email", "Complete your application"]);
  });

  it("reports a failed load", async () => {
    vi.spyOn(careersApi, "listOpenJobs").mockRejectedValue(new Error("network"));
    renderAt("/org/zodiac-patent?view=internships");

    expect(await screen.findByText("Could not load internships.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Open internships" })).toBeNull();
  });

  it("shows the API's own error message when it gives one", async () => {
    // (A 404 here means the organization doesn't exist: the page-level 404,
    // tested in CareersPage.test.)
    vi.spyOn(careersApi, "listOpenJobs").mockRejectedValue(
      new ApiError("Listings are being updated. Please check back soon.", 409, "conflict"),
    );
    renderAt("/org/zodiac-patent?view=internships");

    expect(await screen.findByText("Listings are being updated. Please check back soon.")).toBeInTheDocument();
  });
});

describe("internship listing helpers", () => {
  it("sorts newest first without mutating the input", () => {
    const input = [BARE, PAID, UNPAID];
    expect(sortInternships(input).map((j) => j.id)).toEqual(["paid", "unpaid", "bare"]);
    expect(input.map((j) => j.id)).toEqual(["bare", "paid", "unpaid"]);
  });

  it("never treats an unstated pay status as paid or unpaid", () => {
    const jobs = [PAID, UNPAID, BARE];
    expect(filterInternships(jobs, { ...EMPTY_FILTERS, pay: "paid" }).map((j) => j.id)).toEqual(["paid"]);
    expect(filterInternships(jobs, { ...EMPTY_FILTERS, pay: "unpaid" }).map((j) => j.id)).toEqual(["unpaid"]);
    expect(filterInternships(jobs, EMPTY_FILTERS)).toHaveLength(3);
  });

  it("matches every search word, in any order", () => {
    const jobs = [PAID, UNPAID];
    expect(filterInternships(jobs, { ...EMPTY_FILTERS, query: "  research   BENGALURU " }).map((j) => j.id)).toEqual([
      "paid",
    ]);
    expect(filterInternships(jobs, { ...EMPTY_FILTERS, query: "research remote" })).toHaveLength(0);
  });

  it("derives filter options and summary facts only from stated details", () => {
    expect(filterOptions([BARE])).toEqual({ workModes: [], durations: [], offersPay: false });
    // Pay is offered only when it can narrow the list
    expect(filterOptions([PAID]).offersPay).toBe(false);
    expect(filterOptions([PAID, { ...PAID, id: "paid-2" }]).offersPay).toBe(false);
    expect(filterOptions([PAID, UNPAID]).offersPay).toBe(true);
    expect(filterOptions([PAID, BARE]).offersPay).toBe(true);
    expect(filterOptions([BARE, { ...BARE, id: "bare-2" }]).offersPay).toBe(false);
    expect(internshipSummary([BARE])).toEqual([
      { label: "Open internships", value: "1" },
      { label: "Paid internships", value: "0" },
    ]);
    expect(internshipSummary([PAID])).toContainEqual({ label: "Paid internships", value: "1" });
    expect(internshipSummary([PAID])).toContainEqual({ label: "Duration", value: "6 months" });
  });
});
