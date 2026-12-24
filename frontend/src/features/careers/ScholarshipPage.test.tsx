import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes, LegacyScholarshipRedirect } from "../../app/routes";
import { ApiError } from "../../lib/apiClient";
import {
  getConnectivity,
  reportConnectivityProblem,
  resetConnectivityForTests,
  startConnectivity,
} from "../../lib/connectivity";
import { createQueryClient } from "../../lib/queryClient";
import type { PublicScholarshipSummary } from "../../types/scholarship";
import * as scholarshipsApi from "../scholarships/api";
import { ThemeProvider } from "../theme/ThemeContext";
import * as careersApi from "./api";
import { ScholarshipPage } from "./ScholarshipPage";
import {
  scholarshipApplyPath,
  scholarshipFindApplicationPath,
  scholarshipPath,
  scholarshipStatusPath,
} from "./scholarshipContent";

/** Renders the router's current location, to assert where a redirect landed. */
function LocationProbe() {
  const { pathname, search, hash } = useLocation();
  return <div data-testid="location">{`${pathname}${search}${hash}`}</div>;
}

function scholarship(overrides: Partial<PublicScholarshipSummary> = {}): PublicScholarshipSummary {
  return {
    id: "sch-1",
    title: "Research Scholarship",
    description: "Support for postgraduate research.",
    eligible_education_levels: ["MTECH"],
    eligible_study_years: [1],
    max_amount: "150000.00",
    currency: "INR",
    award_frequency: "ANNUALLY",
    opens_at: "2026-01-01T00:00:00Z",
    closes_at: "2027-03-31T18:29:59Z",
    terms: "Terms text.",
    accepting_applications: true,
    availability: "OPEN",
    ...overrides,
  };
}

function providers(children: ReactNode, url: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

function renderAt(url: string) {
  return render(
    providers(
      <Routes>
        <Route path="/org/:slug/scholarship" element={<ScholarshipPage />} />
      </Routes>,
      url,
    ),
  );
}

let contactEmail: string | null = null;

beforeEach(() => {
  contactEmail = null;
  vi.spyOn(careersApi, "getPublicOrganization").mockImplementation(async (slug) => ({
    name: slug === "zodiac-patent" ? "Zodiac Patent" : "Acme Corp",
    slug,
    careers_contact_email: contactEmail,
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("scholarship route", () => {
  it("is served at the exact published URL, /org/<slug>/scholarship", async () => {
    expect(scholarshipPath("zodiac-patent")).toBe("/org/zodiac-patent/scholarship");
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    render(providers(<AppRoutes />, "/org/zodiac-patent/scholarship"));

    expect(await screen.findByRole("heading", { level: 1, name: /Fund your studies/ })).toBeInTheDocument();
  });

  it("redirects the legacy organization slug to the scholarship page", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    render(providers(<AppRoutes />, "/org/sigvitas/scholarship"));

    expect(await screen.findByRole("heading", { level: 1, name: /Fund your studies/ })).toBeInTheDocument();
    expect(scholarshipsApi.listPublicScholarships).toHaveBeenCalledWith("zodiac-patent");
  });

  it("builds every scholarship link with the correctly spelled segment", () => {
    expect(scholarshipApplyPath("acme", "sch-1")).toBe("/org/acme/scholarship/apply/sch-1");
    expect(scholarshipStatusPath("acme", "tok")).toBe("/org/acme/scholarship/applications/tok");
    expect(scholarshipFindApplicationPath("acme")).toBe("/org/acme/scholarship/applications");
  });

  it("redirects the old misspelled /scolorship URL to /scholarship", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    render(
      providers(
        <>
          <AppRoutes />
          <LocationProbe />
        </>,
        "/org/acme/scolorship?ref=mail#apply",
      ),
    );

    expect(await screen.findByRole("heading", { level: 1, name: /Fund your studies/ })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/org/acme/scholarship?ref=mail#apply");
    expect(scholarshipsApi.listPublicScholarships).toHaveBeenCalledWith("acme");
  });

  it("redirects an emailed /scolorship status link to the same page under /scholarship", () => {
    render(
      providers(
        <Routes>
          <Route path="/org/:slug/scolorship/*" element={<LegacyScholarshipRedirect />} />
          <Route path="/org/:slug/scholarship/applications/:token" element={<LocationProbe />} />
        </Routes>,
        "/org/acme/scolorship/applications/track-123",
      ),
    );

    expect(screen.getByTestId("location")).toHaveTextContent("/org/acme/scholarship/applications/track-123");
  });

  it("redirects a legacy organization slug under the old spelling to the current one", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    render(
      providers(
        <>
          <AppRoutes />
          <LocationProbe />
        </>,
        "/org/sigvitas/scolorship",
      ),
    );

    expect(await screen.findByRole("heading", { level: 1, name: /Fund your studies/ })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/org/zodiac-patent/scholarship");
  });
});

describe("ScholarshipPage content", () => {
  it("shows each published scholarship from the API, for any organization", async () => {
    const list = vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([
      scholarship(),
      scholarship({
        id: "sch-2",
        title: "Design Scholarship",
        max_amount: "10000.00",
        award_frequency: "MONTHLY",
        eligible_education_levels: ["BACHELORS", "MASTERS"],
        eligible_study_years: [],
      }),
    ]);
    renderAt("/org/acme/scholarship");

    const research = await screen.findByRole("article", { name: "Research Scholarship" });
    expect(list).toHaveBeenCalledWith("acme");
    expect(screen.getByText("Acme Corp Scholarship Program")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "2 scholarships" })).toBeInTheDocument();

    // The grant reads in lakhs, on the scholarship's card.
    expect(within(research).getByText("₹1.5 lakhs")).toBeInTheDocument();
    expect(within(research).getByText("per year")).toBeInTheDocument();
    expect(within(research).getByText("M.Tech")).toBeInTheDocument();
    expect(within(research).getByText("Year 1 of study")).toBeInTheDocument();
    expect(within(research).getByText(/^Apply by /)).toBeInTheDocument();

    const design = screen.getByRole("article", { name: "Design Scholarship" });
    expect(within(design).getByText("₹10,000")).toBeInTheDocument();
    expect(within(design).getByText("per month")).toBeInTheDocument();
    expect(within(design).getByText("Bachelor's degree · Master's degree")).toBeInTheDocument();
    expect(within(design).getByRole("link", { name: /Apply now for Design Scholarship/ })).toHaveAttribute(
      "href",
      "/org/acme/scholarship/apply/sch-2",
    );
    // Nothing hardcoded from the original static page remains.
    expect(screen.queryByText(/Patent/)).not.toBeInTheDocument();
  });

  it("states each grant once, beside its scholarship — not in the hero", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([
      scholarship(),
      scholarship({ id: "sch-2", title: "Illustration Scholarship", max_amount: "120000.00" }),
    ]);
    renderAt("/org/acme/scholarship");

    const hero = (await screen.findByRole("heading", { level: 1 })).closest("section") as HTMLElement;
    await screen.findByRole("article", { name: "Research Scholarship" });
    expect(within(hero).queryByText(/₹/)).not.toBeInTheDocument();
    expect(screen.queryByText(/1,50,000|1,20,000/)).not.toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Grant for Research Scholarship" })).toHaveTextContent(
      "₹1.5 lakhs",
    );
    expect(screen.getByRole("complementary", { name: "Grant for Illustration Scholarship" })).toHaveTextContent(
      "₹1.2 lakhs",
    );
    // Each amount appears exactly once on the page.
    expect(screen.getAllByText("₹1.5 lakhs")).toHaveLength(1);
  });

  it("offers Apply now and Explore scholarships in the hero while applications are open", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    renderAt("/org/acme/scholarship");

    await screen.findByRole("article", { name: "Research Scholarship" });
    const hero = screen.getByRole("heading", { level: 1 }).closest("section") as HTMLElement;
    expect(within(hero).getByRole("link", { name: /Apply now/ })).toHaveAttribute("href", "#apply");
    expect(within(hero).getByRole("link", { name: /Explore scholarships/ })).toHaveAttribute("href", "#scholarships");
    expect(within(hero).getByRole("link", { name: /Track an application/ })).toHaveAttribute(
      "href",
      "/org/acme/scholarship/applications",
    );
    expect(within(hero).getByText("Open now")).toBeInTheDocument();
    expect(within(hero).getByRole("img", { name: /students studying together/ })).toBeInTheDocument();
  });

  it("illustrates each grant panel with an alternating, decorative photograph", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([
      scholarship(),
      scholarship({ id: "sch-2", title: "Design Scholarship" }),
      scholarship({ id: "sch-3", title: "Third Scholarship" }),
    ]);
    renderAt("/org/acme/scholarship");

    await screen.findByRole("article", { name: "Research Scholarship" });
    const sources = ["Research Scholarship", "Design Scholarship", "Third Scholarship"].map((title) => {
      const panel = screen.getByRole("complementary", { name: `Grant for ${title}` });
      const img = panel.querySelector("img") as HTMLImageElement;
      // decorative: no accessible name, so the panel still reads label, amount, period
      expect(img).toHaveAttribute("alt", "");
      return img.getAttribute("src");
    });
    expect(sources[0]).not.toBe(sources[1]);
    expect(sources[2]).toBe(sources[0]);
  });

  it("discloses each scholarship's eligibility, dates and full terms inline", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([
      scholarship(),
      scholarship({ id: "sch-2", title: "Design Scholarship", terms: "Design terms." }),
    ]);
    renderAt("/org/acme/scholarship");

    const research = await screen.findByRole("article", { name: "Research Scholarship" });
    const toggle = within(research).getByRole("button", { name: /Eligibility, dates & terms/ });
    // With several scholarships, each starts closed.
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById(toggle.getAttribute("aria-controls") as string) as HTMLElement;
    expect(panel).toHaveAttribute("inert");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toHaveAttribute("inert");
    expect(within(panel).getByRole("heading", { name: "Terms and commitments" })).toBeInTheDocument();
    expect(within(panel).getByText("Terms text.")).toBeInTheDocument();
    expect(within(panel).getByText("Students of M.Tech")).toBeInTheDocument();
    expect(within(panel).getByText("In year 1 of study")).toBeInTheDocument();
    expect(within(panel).getByText("Annually")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the details of a lone scholarship from the start", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    renderAt("/org/acme/scholarship");

    const research = await screen.findByRole("article", { name: "Research Scholarship" });
    expect(within(research).getByRole("button", { name: /Eligibility, dates & terms/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("heading", { level: 2, name: "Our scholarship" })).toBeInTheDocument();
  });

  it("introduces the program with only what the published scholarships say", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([
      scholarship({ eligible_education_levels: ["MTECH"], eligible_study_years: [2] }),
      scholarship({
        id: "sch-2",
        title: "Design Scholarship",
        eligible_education_levels: ["BACHELORS", "MTECH"],
        eligible_study_years: [1],
      }),
    ]);
    renderAt("/org/acme/scholarship");

    const about = await screen.findByRole("region", { name: "Support for the next step in your studies" });
    expect(within(about).getByText(/Each of its 2 scholarships/)).toBeInTheDocument();
    // Levels are the union, once each; years are the union, in order.
    expect(within(about).getByText("Bachelor's degree · M.Tech")).toBeInTheDocument();
    expect(within(about).getByText("Years 1 and 2 of study")).toBeInTheDocument();
    // No amount, and no invented statistic, in the program introduction.
    expect(within(about).queryByText(/₹|\d+\s*(students|scholars|beneficiaries)\b/i)).not.toBeInTheDocument();
  });

  it("reads 'any year' for the program when one scholarship names no year", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([
      scholarship(),
      scholarship({ id: "sch-2", title: "Design Scholarship", eligible_study_years: [] }),
    ]);
    renderAt("/org/acme/scholarship");

    const about = await screen.findByRole("region", { name: "Support for the next step in your studies" });
    expect(within(about).getByText("Any year of study")).toBeInTheDocument();
  });

  it("has its own header: logo, section links, theme switch and Apply now while open", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    render(providers(<AppRoutes />, "/org/zodiac-patent/scholarship"));

    await screen.findByRole("article", { name: "Research Scholarship" });
    const header = screen.getByRole("banner");
    expect(within(header).getByRole("img", { name: "Zodiac Patent" })).toHaveAttribute(
      "src",
      expect.stringMatching(/^\/brand\/zodiac-patent-logo/),
    );
    const nav = within(header).getAllByRole("navigation", { name: "On this page" })[0];
    expect(within(nav).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Scholarships", "#scholarships"],
      ["The program", "#about"],
      ["How it works", "#how-it-works"],
    ]);
    expect(within(header).getByRole("link", { name: /Apply now/ })).toHaveAttribute("href", "#apply");
    expect(within(header).getByRole("button", { name: /Switch to (light|dark) mode/ })).toBeInTheDocument();
  });

  it("offers no header Apply now while nothing is open, and links the apply section instead", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([
      scholarship({ availability: "CLOSED", accepting_applications: false }),
    ]);
    renderAt("/org/acme/scholarship");

    await screen.findByRole("article", { name: "Research Scholarship" });
    const header = screen.getByRole("banner");
    expect(within(header).queryByRole("link", { name: /Apply now/ })).not.toBeInTheDocument();
    expect(within(header).getAllByRole("link", { name: "Apply" })[0]).toHaveAttribute("href", "#apply");
  });

  it("folds the section links into a menu that opens, and closes on Escape or a chosen link", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    renderAt("/org/acme/scholarship");

    await screen.findByRole("article", { name: "Research Scholarship" });
    const button = screen.getByRole("button", { name: "Menu" });
    const menu = document.getElementById(button.getAttribute("aria-controls") as string) as HTMLElement;
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(menu).toHaveAttribute("hidden");

    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(menu).not.toHaveAttribute("hidden");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();

    fireEvent.click(button);
    fireEvent.click(within(menu).getByRole("link", { name: "How it works" }));
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("answers common questions from how applying actually works", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    renderAt("/org/acme/scholarship");

    const faq = await screen.findByRole("region", { name: "Before you apply" });
    expect(within(faq).getByText("Do I need an account to apply?")).toBeInTheDocument();
    expect(within(faq).getByText("A PDF file of up to 10 MB. Other formats are not accepted.")).toBeInTheDocument();
    expect(within(faq).getByText(/Acme Corp will contact you directly/)).toBeInTheDocument();
  });

  it("shows the three application steps and what the form asks for", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    renderAt("/org/acme/scholarship");

    const process = await screen.findByRole("region", { name: "How applying works" });
    const headings = within(process).getAllByRole("heading", { level: 3 });
    expect(headings.map((h) => h.textContent)).toEqual([
      "Verify your email",
      "Apply with your resume",
      "Track your application",
      "What you'll need",
    ]);
    expect(within(process).getByText("Your resume as a PDF, up to 10 MB")).toBeInTheDocument();
  });

  it("marks opening-soon and closed scholarships and offers no apply link for them", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([
      scholarship({
        id: "soon",
        title: "Soon Award",
        availability: "OPENING_SOON",
        accepting_applications: false,
        opens_at: "2027-01-15T00:00:00Z",
      }),
      scholarship({ id: "closed", title: "Closed Award", availability: "CLOSED", accepting_applications: false }),
    ]);
    renderAt("/org/acme/scholarship");

    const soon = await screen.findByRole("article", { name: "Soon Award" });
    expect(within(soon).getByText("Opening soon")).toBeInTheDocument();
    expect(within(soon).queryByRole("link")).not.toBeInTheDocument();
    const closed = screen.getByRole("article", { name: "Closed Award" });
    expect(within(closed).getByText("Closed")).toBeInTheDocument();
    expect(within(closed).getAllByText("Applications closed").length).toBeGreaterThan(0);
    expect(within(closed).queryByRole("link")).not.toBeInTheDocument();

    // None open: no Apply now in the hero, and the apply section says when applications open.
    const hero = screen.getByRole("heading", { level: 1 }).closest("section") as HTMLElement;
    expect(within(hero).queryByRole("link", { name: /Apply now/ })).not.toBeInTheDocument();
    const apply = screen.getByRole("region", { name: "Ready to apply?" });
    expect(within(apply).getByText("Applications opening soon")).toBeInTheDocument();
    expect(within(apply).getByText(/Scholarship applications open on/)).toBeInTheDocument();
  });

  it("lists open scholarships in the apply section, with the status lookup link", async () => {
    contactEmail = "careers@acme.test";
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    renderAt("/org/acme/scholarship");

    const apply = await screen.findByRole("region", { name: "Ready to apply?" });
    expect(within(apply).getByRole("link", { name: /Research Scholarship/ })).toHaveAttribute(
      "href",
      "/org/acme/scholarship/apply/sch-1",
    );
    expect(within(apply).getByRole("link", { name: /Check application status/ })).toHaveAttribute(
      "href",
      "/org/acme/scholarship/applications",
    );
    expect(within(apply).getByRole("link", { name: "careers@acme.test" })).toHaveAttribute(
      "href",
      "mailto:careers@acme.test",
    );
  });

  it("shows the missing state when the organization has no listed scholarship", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([]);
    renderAt("/org/acme/scholarship");

    expect(await screen.findByText("No scholarship program here")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View open roles/ })).toHaveAttribute("href", "/org/acme");
  });

  it("shows the missing state for an unknown organization", async () => {
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockRejectedValue(
      new ApiError("Not found", 404, "not_found"),
    );
    renderAt("/org/nobody/scholarship");

    expect(await screen.findByText("No scholarship program here")).toBeInTheDocument();
  });

  it("does not use the Programs API", async () => {
    const programs = vi.spyOn(careersApi, "listPublicPrograms");
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([scholarship()]);
    renderAt("/org/acme/scholarship");

    await screen.findByRole("article", { name: "Research Scholarship" });
    expect(programs).not.toHaveBeenCalled();
  });
});

/**
 * With the API down (scholarships never loaded), the page shows a "can't
 * load" state with Retry in place of skeletons that would wait out the whole
 * outage; scholarships already on screen stay. Real API client, retry policy
 * and connectivity tracking — only `fetch` is stubbed.
 */
describe("ScholarshipPage during an outage", () => {
  const backend = { up: true };
  let stopConnectivity: () => void = () => {};

  function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }

  function renderWithAppQueryClient(url: string) {
    return render(
      <QueryClientProvider client={createQueryClient()}>
        <ThemeProvider>
          <MemoryRouter initialEntries={[url]}>
            <Routes>
              <Route path="/org/:slug/scholarship" element={<ScholarshipPage />} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
    resetConnectivityForTests();
    stopConnectivity = startConnectivity();
    backend.up = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (!backend.up) throw new TypeError("Failed to fetch");
        const url = String(input);
        if (url.endsWith("/healthz")) return json({ status: "ok" });
        if (url.endsWith("/scholarships")) return json([scholarship()]);
        return json({ error: { code: "not_found", message: "Not found" } }, 404);
      }),
    );
  });

  afterEach(() => {
    stopConnectivity();
    resetConnectivityForTests();
    onlineManager.setOnline(true);
    vi.unstubAllGlobals();
  });

  it("shows a contextual unavailable state with Retry, then loads by itself when the API is back", async () => {
    backend.up = false;
    renderWithAppQueryClient("/org/acme/scholarship");

    expect(await screen.findByText("Scholarships can't load right now")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Loading scholarships" })).not.toBeInTheDocument();
    // Not the old red error, and not the banner's wording again.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/couldn't reach the server/)).not.toBeInTheDocument();

    backend.up = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("article", { name: "Research Scholarship" })).toBeInTheDocument();
    expect(screen.queryByText(/can't load right now/)).not.toBeInTheDocument();
  });

  it("keeps loaded scholarships on screen when the API goes down", async () => {
    renderWithAppQueryClient("/org/acme/scholarship");
    await screen.findByRole("article", { name: "Research Scholarship" });

    backend.up = false;
    act(() => reportConnectivityProblem());
    await waitFor(() => expect(getConnectivity().status).toBe("unreachable"));

    expect(screen.getByRole("article", { name: "Research Scholarship" })).toBeInTheDocument();
    expect(screen.queryByText(/can't load right now/)).not.toBeInTheDocument();
  });

  it("keeps the normal skeleton while loading with the API reachable", () => {
    renderWithAppQueryClient("/org/acme/scholarship");
    expect(screen.getByRole("status", { name: "Loading scholarships" })).toBeInTheDocument();
  });
});
