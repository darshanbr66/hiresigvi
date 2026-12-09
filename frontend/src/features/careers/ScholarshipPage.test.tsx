import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../../app/routes";
import type { PublicProgramSummary } from "../../types/program";
import { ThemeProvider } from "../theme/ThemeContext";
import * as careersApi from "./api";
import { ScholarshipPage } from "./ScholarshipPage";
import { scholarshipPath, scholarshipPrograms } from "./scholarshipContent";

function program(overrides: Partial<PublicProgramSummary>): PublicProgramSummary {
  return {
    id: "program-1",
    title: "M.Tech Patent Scholarship",
    training_duration_options: [],
    eligible_education_levels: ["MTECH"],
    application_closes_at: null,
    accepting_applications: true,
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
        <Route path="/org/:slug/scolorship" element={<ScholarshipPage />} />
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
  it("is served at the exact published URL, /org/zodiac-patent/scolorship", async () => {
    expect(scholarshipPath("zodiac-patent")).toBe("/org/zodiac-patent/scolorship");
    vi.spyOn(careersApi, "listPublicPrograms").mockResolvedValue([]);
    render(providers(<AppRoutes />, "/org/zodiac-patent/scolorship"));

    expect(await screen.findByRole("heading", { level: 1, name: /Fund your M\.Tech/ })).toBeInTheDocument();
  });

  it("redirects the legacy organization slug to the scholarship page", async () => {
    vi.spyOn(careersApi, "listPublicPrograms").mockResolvedValue([]);
    render(providers(<AppRoutes />, "/org/sigvitas/scolorship"));

    expect(await screen.findByRole("heading", { level: 1, name: /Fund your M\.Tech/ })).toBeInTheDocument();
    expect(careersApi.listPublicPrograms).toHaveBeenCalledWith("zodiac-patent");
  });
});

describe("ScholarshipPage content", () => {
  beforeEach(() => {
    vi.spyOn(careersApi, "listPublicPrograms").mockResolvedValue([]);
  });

  it("shows both scholarships with their yearly grants and eligibility", async () => {
    renderAt("/org/zodiac-patent/scolorship");

    const writer = await screen.findByRole("article", { name: "Patent Writer" });
    expect(within(writer).getByText(/₹1,50,000/)).toBeInTheDocument();
    expect(within(writer).getByText(/₹1\.5 lakh per year/)).toBeInTheDocument();
    expect(within(writer).getByText("M.Tech 1st-year students")).toBeInTheDocument();

    const illustrator = screen.getByRole("article", { name: "Patent Illustrator" });
    expect(within(illustrator).getByText(/₹1,20,000/)).toBeInTheDocument();
    expect(within(illustrator).getByText(/₹1\.2 lakh per year/)).toBeInTheDocument();
    expect(within(illustrator).getByText("M.Tech 1st-year students")).toBeInTheDocument();

    const grants = within(screen.getByRole("list", { name: "Yearly scholarship grants" })).getAllByRole("listitem");
    expect(grants.map((g) => g.textContent)).toEqual([
      expect.stringContaining("Patent Writer"),
      expect.stringContaining("Patent Illustrator"),
    ]);
  });

  it("states both commitments", async () => {
    renderAt("/org/zodiac-patent/scolorship");

    expect(await screen.findByText(/several hours every week/i)).toBeInTheDocument();
    expect(screen.getByText(/at least 2 years after completing their M\.Tech/i)).toBeInTheDocument();
  });

  it("does not invent unapproved terms (weekly hours, payment schedule)", async () => {
    const { container } = renderAt("/org/zodiac-patent/scolorship");
    await screen.findByRole("article", { name: "Patent Writer" });

    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\d+\s*hours/i);
    expect(text).not.toMatch(/monthly|quarterly|per semester/i);
  });

  it("points the hero call to action at the apply section", async () => {
    renderAt("/org/zodiac-patent/scolorship");

    expect(await screen.findByRole("link", { name: /Apply now/ })).toHaveAttribute("href", "#apply");
    expect(screen.getByRole("region", { name: "Ready to apply?" })).toHaveAttribute("id", "apply");
  });
});

describe("ScholarshipPage apply section", () => {
  it("links each open M.Tech program to the existing program application flow", async () => {
    vi.spyOn(careersApi, "listPublicPrograms").mockResolvedValue([
      program({ id: "p-mtech", title: "Patent Writer Scholarship" }),
      program({ id: "p-closed", title: "Closed Program", accepting_applications: false }),
      program({ id: "p-ug", title: "Graduate Training", eligible_education_levels: ["BACHELORS"] }),
    ]);
    renderAt("/org/zodiac-patent/scolorship");

    const list = await screen.findByRole("list", { name: "Open scholarship programs" });
    const links = within(list).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "/programs/p-mtech");
    expect(links[0]).toHaveTextContent("Patent Writer Scholarship");
  });

  it("says applications open soon when no scholarship program is published", async () => {
    vi.spyOn(careersApi, "listPublicPrograms").mockResolvedValue([]);
    contactEmail = "careers@example.com";
    renderAt("/org/zodiac-patent/scolorship");

    expect(await screen.findByText("Applications opening soon")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "careers@example.com" })).toHaveAttribute(
      "href",
      "mailto:careers@example.com",
    );
    expect(screen.getByRole("link", { name: /Explore open roles/ })).toHaveAttribute("href", "/org/zodiac-patent");
  });

  it("shows a loading state, then an error when programs fail to load", async () => {
    vi.spyOn(careersApi, "listPublicPrograms").mockRejectedValue(new Error("network"));
    renderAt("/org/zodiac-patent/scolorship");

    expect(screen.getByRole("status", { name: "Loading scholarship programs" })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load scholarship programs");
    // the landing content stays readable
    expect(screen.getByRole("article", { name: "Patent Writer" })).toBeInTheDocument();
  });
});

describe("ScholarshipPage for another organization", () => {
  it("does not show Zodiac Patent's scholarship", async () => {
    vi.spyOn(careersApi, "listPublicPrograms").mockResolvedValue([]);
    renderAt("/org/acme-corp/scolorship");

    expect(await screen.findByText("No scholarship program here")).toBeInTheDocument();
    expect(screen.queryByText("Patent Writer")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View open roles/ })).toHaveAttribute("href", "/org/acme-corp");
  });
});

describe("scholarshipPrograms", () => {
  it("keeps only accepting programs open to M.Tech students", () => {
    const kept = scholarshipPrograms([
      program({ id: "a" }),
      program({ id: "b", eligible_education_levels: ["MTECH", "PHD"] }),
      program({ id: "c", accepting_applications: false }),
      program({ id: "d", eligible_education_levels: ["PHD"] }),
    ]);
    expect(kept.map((p) => p.id)).toEqual(["a", "b"]);
  });
});
