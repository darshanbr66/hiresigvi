import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes, LegacyScholarshipRedirect } from "../../app/routes";
import { ApiError } from "../../lib/apiClient";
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

    expect(await screen.findByRole("heading", { level: 3, name: "Research Scholarship" })).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith("acme");
    expect(screen.getByText("Acme Corp Scholarship Program")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "2 scholarships" })).toBeInTheDocument();

    const grants = screen.getByRole("list", { name: "Scholarship grants" });
    expect(within(grants).getByText("₹1,50,000")).toBeInTheDocument();
    expect(within(grants).getByText("per year · Open")).toBeInTheDocument();
    expect(within(grants).getByText("per month · Open")).toBeInTheDocument();

    const design = screen.getByRole("article", { name: "Design Scholarship" });
    expect(within(design).getByText("Bachelor's degree, Master's degree students")).toBeInTheDocument();
    expect(within(design).getByRole("link", { name: /Apply for Design Scholarship/ })).toHaveAttribute(
      "href",
      "/org/acme/scholarship/apply/sch-2",
    );
    // Nothing hardcoded from the original static page remains.
    expect(screen.queryByText(/Patent/)).not.toBeInTheDocument();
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

    // None open: the apply section says when applications open.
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
    expect(within(apply).getByRole("link", { name: /Already applied/ })).toHaveAttribute(
      "href",
      "/org/acme/scholarship/applications",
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

    await screen.findByRole("heading", { level: 3, name: "Research Scholarship" });
    expect(programs).not.toHaveBeenCalled();
  });
});
