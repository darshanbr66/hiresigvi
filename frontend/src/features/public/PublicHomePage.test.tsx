import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as careersApi from "../careers/api";
import { CareersPage } from "../careers/CareersPage";
import { ScholarshipPage } from "../careers/ScholarshipPage";
import * as scholarshipsApi from "../scholarships/api";
import { ThemeProvider } from "../theme/ThemeContext";
import { careersPath } from "./careersOrg";
import { PublicHomePage } from "./PublicHomePage";

function renderHome() {
  return render(
    <ThemeProvider>
      <MemoryRouter>
        <PublicHomePage />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

/** The hero's opportunity cards: the one place all five opportunities are
 * listed as entries (links, or unavailable links for Coming Soon). */
const index = () => screen.getByRole("list", { name: "Opportunity categories" });
const entry = (title: string) => within(index()).getByRole("link", { name: new RegExp(`^${title}`) });

describe("PublicHomePage", () => {
  it("is branded ZPHIREX with Zodiac Patent's official logo — never Sigvitas or HireZ", () => {
    const { container } = renderHome();

    expect(screen.getByRole("img", { name: "ZPHIREX" })).toBeInTheDocument();
    const logo = screen.getByRole("img", { name: "Zodiac Patent" });
    // the official logo, or the same artwork with a charcoal wordmark on the light theme
    expect(logo.getAttribute("src")).toMatch(/^\/brand\/zodiac-patent-logo(-on-light)?\.png$/);
    expect(logo.closest("a")).toHaveAttribute("href", "https://zodiacpatent.com/");
    expect(container.textContent).not.toMatch(/sigvitas|hirez/i);
    for (const el of container.querySelectorAll("[aria-label], [alt]")) {
      expect(`${el.getAttribute("aria-label")} ${el.getAttribute("alt")}`).not.toMatch(/sigvitas|hirez/i);
    }
    expect(document.title).toBe("Careers at Zodiac Patent | ZPHIREX");
  });

  it("has one h1 and a heading for each section, in order", () => {
    renderHome();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Precision behind every invention.");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Ways to join",
      "Fund your studies. Grow your career with Zodiac Patent.",
      "The people who solve critical issues with U.S. patents.",
    ]);
  });

  it("lays the hero out as the headline and subtitle over the card grid, beside FIG. 1 — no buttons", () => {
    renderHome();

    const hero = screen.getByRole("region", { name: "Precision behind every invention." });
    expect([...hero.children].map((el) => el.className.split(" ")[0])).toEqual(["zx-hero-main", "zx-fig"]);
    const main = hero.querySelector(".zx-hero-main") as HTMLElement;
    // the headline, then the five cards: no sixth cell, filler or animation
    expect([...main.children].map((el) => el.className)).toEqual(["zx-hero-head", "zx-opps"]);
    const head = main.querySelector(".zx-hero-head") as HTMLElement;
    expect([...head.children].map((el) => el.className.split(" ")[0])).toEqual(["zx-label", "zx-title", "zx-hero-sub"]);
    expect(head.querySelector(".zx-hero-sub")).toHaveTextContent(
      "U.S. patent drafting, quality control and intellectual property support — build your career with us.",
    );
    expect(hero.querySelector("canvas")).toBeNull();
    // no buttons, extra links or company card in the hero: the five cards are its only links
    expect(within(hero).getAllByRole("link")).toHaveLength(5);
    expect(within(hero).queryByRole("button")).toBeNull();
    expect(hero.querySelector(".zx-fig .zx-callouts")).not.toBeNull();
  });

  it("links the header to each section, and every target exists", () => {
    const { container } = renderHome();

    const nav = screen.getByRole("navigation", { name: "On this page" });
    const targets = within(nav)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    expect(targets).toEqual(["#opportunities", "#scholarships", "#about"]);
    for (const target of [...targets, "#zx-main"]) {
      expect(container.querySelector(target as string)).not.toBeNull();
    }
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#zx-main");
  });

  it("shows exactly five opportunity cards, the open ones first", () => {
    renderHome();

    const titles = [...index().querySelectorAll(".zx-opp-title")].map((t) => t.textContent);
    expect(titles).toEqual(["Open Roles", "Scholarships", "Internships", "Campus Hiring", "Training Programs"]);
    expect([...index().querySelectorAll(".zx-opp-text")].map((t) => t.textContent)).toEqual([
      "Explore current job opportunities.",
      "Discover financial support for your education.",
      "Explore internship opportunities.",
      "Opportunities for students and graduates.",
      "Build skills through training programs.",
    ]);
    // the only real links (with a destination): Open Roles, Scholarships and Internships
    expect(index().querySelectorAll("a[href]")).toHaveLength(3);
  });

  it("keeps Open Roles linked to the careers page's All view", () => {
    renderHome();

    expect(careersPath).toBe("/org/zodiac-patent");
    const openRoles = entry("Open Roles");
    expect(openRoles.tagName).toBe("A");
    expect(openRoles).toHaveAttribute("href", "/org/zodiac-patent?view=all");
    expect(openRoles).not.toHaveAttribute("aria-disabled");
    expect(openRoles).toHaveTextContent("View Open Roles");
    expect(openRoles).not.toHaveTextContent("Coming Soon");
  });

  it("links Scholarships to the public scholarship page with a relative route", () => {
    renderHome();

    const scholarships = entry("Scholarships");
    expect(scholarships.tagName).toBe("A");
    expect(scholarships).toHaveAttribute("href", "/org/zodiac-patent/scholarship");
    expect(scholarships).not.toHaveAttribute("aria-disabled");
    expect(scholarships).toHaveTextContent("View Scholarships");
    expect(scholarships).not.toHaveTextContent("Coming Soon");
  });

  it("links Internships to the careers page's Internships view with a relative route", () => {
    renderHome();

    const internships = entry("Internships");
    expect(internships.tagName).toBe("A");
    expect(internships).toHaveAttribute("class", "zx-opp");
    expect(internships).toHaveAttribute("href", "/org/zodiac-patent?view=internships");
    expect(internships).not.toHaveAttribute("aria-disabled");
    expect(internships.querySelector(".zx-opp-status")).toHaveTextContent(/^View Internships$/);
    expect(internships.querySelector(".zx-opp-status svg")).not.toBeNull();
    expect(internships).not.toHaveTextContent("Coming Soon");
  });

  it.each(["Campus Hiring", "Training Programs"])(
    "shows %s as an inactive Coming Soon card",
    (title) => {
      renderHome();

      const item = entry(title);
      expect(item.tagName).toBe("DIV");
      // the same card class as the open ones (nothing "disabled" added)
      expect(item).toHaveAttribute("class", "zx-opp");
      expect(item.querySelector(".zx-opp-text")?.textContent).toBeTruthy();
      expect(item.querySelector(".zx-opp-status")).toHaveTextContent(/^Coming Soon$/);
      // no arrow: nowhere to go
      expect(item.querySelector(".zx-opp-status svg")).toBeNull();
      // keyboard-reachable, announced as unavailable, with nowhere to go
      expect(item).toHaveAttribute("tabindex", "0");
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).not.toHaveAttribute("href");
      expect(item.querySelector("a, button, [href]")).toBeNull();
    },
  );

  it("numbers the cards 01–05 with an icon each, as decoration outside every card's accessible name", () => {
    renderHome();

    const nums = [...index().querySelectorAll(".zx-opp-num")];
    expect(nums.map((n) => n.textContent)).toEqual(["01", "02", "03", "04", "05"]);
    const icons = [...index().querySelectorAll(".zx-opp-icon")];
    expect(icons).toHaveLength(5);
    for (const el of [...nums, ...icons]) expect(el).toHaveAttribute("aria-hidden", "true");
    for (const icon of icons) expect(icon.querySelector("svg")).not.toBeNull();
    expect(entry("Open Roles")).toHaveAccessibleName(
      "Open Roles Explore current job opportunities. View Open Roles",
    );
    expect(entry("Internships")).toHaveAccessibleName(
      "Internships Explore internship opportunities. View Internships",
    );
    expect(entry("Campus Hiring")).toHaveAccessibleName(
      "Campus Hiring Opportunities for students and graduates. Coming Soon",
    );
  });

  it("expands Open Roles in Ways to join and lists the ones not open yet as plain Coming Soon text", () => {
    renderHome();

    const join = screen.getByRole("region", { name: "Ways to join" });
    expect(within(join).getByRole("link", { name: "View Open Roles" })).toHaveAttribute(
      "href",
      "/org/zodiac-patent?view=all",
    );
    const soon = [...join.querySelectorAll(".zx-soon-item")];
    expect(soon.map((li) => li.querySelector(".zx-soon-name")?.textContent)).toEqual([
      "Campus Hiring",
      "Training Programs",
    ]);
    expect(soon.map((li) => li.querySelector(".zx-soon-text")?.textContent)).toEqual([
      "Explore opportunities for students and campus candidates.",
      "Discover training and trainee opportunities.",
    ]);
    for (const li of soon) {
      expect(li).toHaveTextContent("Coming Soon");
      // text only: not a second set of focus stops
      expect(li.querySelector("a, button, [tabindex]")).toBeNull();
    }
  });

  it("spotlights the scholarships with a link to the scholarship page", () => {
    renderHome();

    const spot = screen.getByRole("region", { name: /Fund your studies/ });
    expect(within(spot).getByRole("link", { name: "View Scholarships" })).toHaveAttribute(
      "href",
      "/org/zodiac-patent/scholarship",
    );
  });

  it("describes Zodiac Patent only in its own words: services and years, no statistics", () => {
    renderHome();

    const about = screen.getByRole("region", { name: /The people who solve critical issues/ });
    const spec = within(about).getByRole("list", { name: "What Zodiac Patent does" });
    expect(within(spec).getAllByRole("listitem").map((li) => li.querySelector(".zx-spec-title")?.textContent)).toEqual([
      "U.S. patent application drafting",
      "U.S. patent quality control",
      "U.S. patent litigation support",
    ]);
    expect(about).toHaveTextContent("since 2004");
    // no figures beyond the year: no percentages, counts or awards
    expect(about.textContent).not.toMatch(/\d+\s*%|\d{2,}\+|award/i);
    const site = within(about).getByRole("link", { name: /Visit zodiacpatent\.com/ });
    expect(site).toHaveAttribute("href", "https://zodiacpatent.com/");
    expect(site).toHaveAttribute("target", "_blank");
    expect(site).toHaveAttribute("rel", "noopener noreferrer");
    expect(site).toHaveAccessibleName("Visit zodiacpatent.com (opens in a new tab)");
  });

  it("annotates the hero photograph as FIG. 1, with the drawing hidden from assistive tech", () => {
    const { container } = renderHome();

    const photo = screen.getByRole("img", { name: "A 3D-printed gear-train prototype on a workbench" });
    expect(photo).toHaveAttribute("loading", "eager");
    expect(photo.getAttribute("srcset")).toContain("/images/d/home/fig1-gear-train-1254.webp 1254w");
    const callouts = container.querySelector(".zx-callouts");
    expect(callouts).toHaveAttribute("aria-hidden", "true");
    expect(callouts?.textContent).toContain("FIG. 1");
    // the lines share the photograph's square pixel grid and crop as it does
    // (object-fit: cover), so they stay on their parts if the frame stretches
    expect(photo).toHaveAttribute("width", "1254");
    expect(photo).toHaveAttribute("height", "1254");
    expect(callouts).toHaveAttribute("viewBox", "0 0 2000 2000");
    expect(callouts).toHaveAttribute("preserveAspectRatio", "xMidYMid slice");
    // the photographs below the hero load lazily
    for (const alt of ["Colleagues reviewing a technical drawing together", "Students working together"]) {
      expect(screen.getByRole("img", { name: alt })).toHaveAttribute("loading", "lazy");
    }
  });

  it("uses the light-theme logo on the light theme and the original on dark", () => {
    localStorage.setItem("ai-recruitment-theme", "dark");
    const { unmount } = renderHome();
    expect(screen.getByRole("img", { name: "Zodiac Patent" })).toHaveAttribute("src", "/brand/zodiac-patent-logo.png");
    unmount();
    localStorage.setItem("ai-recruitment-theme", "light");
    renderHome();
    expect(screen.getByRole("img", { name: "Zodiac Patent" })).toHaveAttribute(
      "src",
      "/brand/zodiac-patent-logo-on-light.png",
    );
    localStorage.removeItem("ai-recruitment-theme");
  });

  it("keeps the staff sign-in as a quiet header link", () => {
    renderHome();

    const staff = within(screen.getByRole("banner")).getByRole("link", { name: "Staff sign in" });
    expect(staff).toHaveAttribute("href", "/recruiter/login");
    expect(staff).not.toHaveClass("btn");
  });

  it("ends with a slim footer: the open opportunities, the official site, staff sign-in", () => {
    renderHome();

    const footer = screen.getByRole("contentinfo");
    const links = within(footer).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/org/zodiac-patent?view=all",
      "/org/zodiac-patent/scholarship",
      "https://zodiacpatent.com/",
      "/recruiter/login",
    ]);
    expect(footer).toHaveTextContent(`© ${new Date().getFullYear()} Zodiac Patent`);
  });
});

describe("homepage card -> careers tab", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function renderHomeWithCareers() {
    vi.spyOn(careersApi, "listOpenJobs").mockResolvedValue([]);
    vi.spyOn(careersApi, "listPublicPrograms").mockResolvedValue([]);
    vi.spyOn(scholarshipsApi, "listPublicScholarships").mockResolvedValue([]);
    vi.spyOn(careersApi, "getPublicOrganization").mockResolvedValue({
      name: "Zodiac Patent",
      slug: "zodiac-patent",
      careers_contact_email: null,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <MemoryRouter initialEntries={["/"]}>
            <Routes>
              <Route path="/" element={<PublicHomePage />} />
              <Route path="/org/:slug" element={<CareersPage />} />
              <Route path="/org/:slug/scholarship" element={<ScholarshipPage />} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>,
    );
  }

  it.each(["Campus Hiring", "Training Programs"])(
    "%s goes nowhere on click, keyboard or touch",
    (title) => {
      renderHomeWithCareers();
      const item = entry(title);
      item.focus();
      expect(item).toHaveFocus();
      for (const target of [item, item.querySelector(".zx-opp-status") as HTMLElement]) {
        fireEvent.click(target);
        fireEvent.keyDown(target, { key: "Enter" });
        fireEvent.keyDown(target, { key: " " });
        fireEvent.touchStart(target);
        fireEvent.touchEnd(target);
      }
      // still on the homepage: the careers page never opened
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Precision behind every invention.");
      expect(screen.queryByRole("navigation", { name: "Opportunity type" })).not.toBeInTheDocument();
    },
  );

  it.each([
    ["the hero card", () => entry("Open Roles")],
    ["Ways to join", () => screen.getByRole("link", { name: "View Open Roles" })],
  ])("Open Roles (%s) opens the careers page on the All tab", async (_where, link) => {
    renderHomeWithCareers();

    fireEvent.click(link());

    const tabs = await screen.findByRole("navigation", { name: "Opportunity type" });
    expect(within(tabs).getByRole("link", { name: "All" })).toHaveAttribute("aria-current", "page");
    expect(within(tabs).getByRole("link", { name: "Open Roles" })).not.toHaveAttribute("aria-current");
  });

  it("Internships opens the careers page on the Internships tab", async () => {
    renderHomeWithCareers();

    fireEvent.click(entry("Internships"));

    const tabs = await screen.findByRole("navigation", { name: "Opportunity type" });
    expect(within(tabs).getByRole("link", { name: "Internships" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Internship Opportunities");
    expect(await screen.findByText("No internships open right now")).toBeInTheDocument();
  });

  it.each([
    ["the hero card", () => entry("Scholarships")],
    ["the spotlight", () => screen.getByRole("link", { name: "View Scholarships" })],
  ])("Scholarships (%s) opens the public scholarship page", async (_where, link) => {
    renderHomeWithCareers();

    fireEvent.click(link());

    expect(await screen.findByRole("heading", { level: 1, name: /Fund your studies/ })).toBeInTheDocument();
    expect(scholarshipsApi.listPublicScholarships).toHaveBeenCalledWith("zodiac-patent");
  });
});
