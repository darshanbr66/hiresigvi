import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { lazy, Suspense, type ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../../app/AppShell";
import { AppRoutes } from "../../app/routes";
import { ApiError } from "../../lib/apiClient";
import {
  checkConnectivity,
  getConnectivity,
  reportConnectivityProblem,
  resetConnectivityForTests,
} from "../../lib/connectivity";
import { ConnectionBanner } from "../../shared/components/ConnectionBanner";
import { ToastProvider } from "../../shared/components/ToastContext";
import { CHUNK_RELOAD_KEY, pageReload } from "../../shared/lib/errorPages";
import * as auth from "../auth/AuthContext";
import * as careersApi from "../careers/api";
import { careersPath } from "../public/careersOrg";
import * as activitiesApi from "../recruiter/activities/api";
import { ActivitiesPage } from "../recruiter/activities/ActivitiesPage";
import { ThemeProvider } from "../theme/ThemeContext";
import { AppErrorBoundary } from "./ErrorBoundary";
import { ServiceUnavailablePage } from "./ErrorPages";

type AuthValue = ReturnType<typeof auth.useAuth>;

function mockAuth(overrides: Partial<AuthValue>) {
  vi.spyOn(auth, "useAuth").mockReturnValue({
    status: "unauthenticated",
    user: null,
    accessToken: null,
    isSuperAdmin: false,
    login: vi.fn(),
    logout: vi.fn(),
    retrySession: vi.fn(),
    ...overrides,
  });
}

const RECRUITER = { status: "authenticated" as const, user: { full_name: "Rita Recruiter", roles: ["RECRUITER"], organization_id: "org-1" } as AuthValue["user"] };
const SUPER_ADMIN = {
  status: "authenticated" as const,
  isSuperAdmin: true,
  user: { full_name: "Sam Admin", roles: ["SUPER_ADMIN"], organization_id: null } as AuthValue["user"],
};

function providers(children: ReactNode, url = "/") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

beforeEach(() => {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
  resetConnectivityForTests();
  // Any API call made by a page in these tests gets a plain 404.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404 })),
  );
});

afterEach(() => {
  resetConnectivityForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("routing to the 404 page", () => {
  it("shows the branded public 404 for an unknown public URL (no redirect home)", async () => {
    mockAuth({});
    render(providers(<AppRoutes />, "/no-such-page"));

    expect(await heading("We can't find that page.")).toBeInTheDocument();
    expect(screen.getByText("The link may be broken or the page may have moved.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Browse Opportunities/ })).toHaveAttribute("href", careersPath);
    expect(screen.getByRole("button", { name: /Go Back/ })).toBeInTheDocument();
    // Public look, no staff navigation; search engines told not to index it.
    expect(screen.getByRole("link", { name: "ZPHIREX home" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: /primary/i })).not.toBeInTheDocument();
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute("content", "noindex");
    await waitFor(() => expect(document.title).toBe("Page not found · ZPHIREX"));
  });

  it("shows a 404 inside the recruiter shell, keeping the navigation", async () => {
    mockAuth(RECRUITER);
    render(providers(<AppRoutes />, "/recruiter/no-such-page"));

    expect(await heading("We can't find that page.")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Jobs/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: /Go to Dashboard/ })).toHaveAttribute("href", "/recruiter");
    expect(screen.queryByRole("link", { name: "ZPHIREX home" })).not.toBeInTheDocument();
  });

  it("shows a 404 inside the control-center shell", async () => {
    mockAuth(SUPER_ADMIN);
    render(providers(<AppRoutes />, "/admin/no-such-page"));

    expect(await heading("We can't find that page.")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Organizations/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: /Go to Dashboard/ })).toHaveAttribute("href", "/admin");
  });

  it("shows the 404 for an unknown organization instead of a made-up careers page", async () => {
    mockAuth({});
    vi.spyOn(careersApi, "getPublicOrganization").mockRejectedValue(new ApiError("Organization not found.", 404, "not_found"));
    vi.spyOn(careersApi, "listOpenJobs").mockRejectedValue(new ApiError("Organization not found.", 404, "not_found"));
    vi.spyOn(careersApi, "listPublicPrograms").mockRejectedValue(new ApiError("Organization not found.", 404, "not_found"));
    render(providers(<AppRoutes />, "/org/garbage-co"));

    expect(await heading("We can't find that page.")).toBeInTheDocument();
    expect(screen.queryByText(/Garbage Co Careers/i)).not.toBeInTheDocument();
  });

  it("keeps a missing role as the page's own in-place not-found, not the page-level 404", async () => {
    mockAuth({});
    vi.spyOn(careersApi, "getOpenJob").mockRejectedValue(new ApiError("This role could not be found.", 404, "not_found"));
    render(providers(<AppRoutes />, "/org/acme/jobs/00000000-0000-0000-0000-000000000000"));

    expect(await screen.findByText("This role could not be found.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Back to open roles/ })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "We can't find that page." })).not.toBeInTheDocument();
  });
});

describe("existing redirects still apply first", () => {
  it("sends a signed-out visitor at an unknown recruiter URL to sign in", async () => {
    mockAuth({ status: "unauthenticated" });
    render(providers(<AppRoutes />, "/recruiter/no-such-page"));
    expect(await heading("Sign in")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "We can't find that page." })).not.toBeInTheDocument();
  });

  it("sends a super admin at a recruiter URL to the control center, not a 404", async () => {
    mockAuth(SUPER_ADMIN);
    render(providers(<AppRoutes />, "/recruiter/no-such-page"));
    expect(await screen.findByText("Super Admin")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "We can't find that page." })).not.toBeInTheDocument();
  });

  it("sends a recruiter at a control-center URL back to the recruiter app, not a 404", async () => {
    mockAuth(RECRUITER);
    render(providers(<AppRoutes />, "/admin/no-such-page"));
    expect(await screen.findByText("Recruiter Portal")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "We can't find that page." })).not.toBeInTheDocument();
  });
});

describe("route-level 403", () => {
  it("shows Access Denied in place of a page the account may not use", async () => {
    mockAuth({ ...RECRUITER, accessToken: "token" });
    vi.spyOn(activitiesApi, "listActivities").mockRejectedValue(new ApiError("Forbidden", 403, "forbidden"));
    render(providers(<ActivitiesPage />));

    expect(await heading("You don't have access to this page.")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your account doesn't have permission to access this area. Contact your organization administrator if you need access.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Return to My Dashboard/ })).toHaveAttribute("href", "/recruiter");
  });
});

/** Throws while `state.broken` is set. */
const state = { broken: true };
function Fragile({ error }: { error: unknown }) {
  if (state.broken) throw error;
  return <p>page content</p>;
}

function renderBoundary(children: ReactNode, url = "/broken") {
  return render(
    providers(
      <>
        <AppErrorBoundary>
          <Routes>
            <Route path="/" element={<p>home content</p>} />
            <Route path="/broken" element={children} />
            <Route path="/recruiter/*" element={children} />
          </Routes>
        </AppErrorBoundary>
        <ConnectionBanner />
      </>,
      url,
    ),
  );
}

describe("application error boundary", () => {
  beforeEach(() => {
    state.broken = true;
    // React reports caught render errors on the console; expected here.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("shows the branded 500 instead of a blank page, without the error's details", async () => {
    renderBoundary(<Fragile error={new Error("KeyError: internal_column at db.py:42")} />);

    expect(await heading("Something went wrong on our side.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Try Again/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go Home" })).toHaveAttribute("href", "/");
    expect(document.body).not.toHaveTextContent("KeyError");
    expect(document.body).not.toHaveTextContent("db.py");
    // No request id for a rendering error: nothing is made up.
    expect(screen.queryByText("Reference ID")).not.toBeInTheDocument();
  });

  it("recovers with Try Again once the cause is gone", async () => {
    renderBoundary(<Fragile error={new Error("boom")} />);
    await heading("Something went wrong on our side.");

    state.broken = false;
    fireEvent.click(screen.getByRole("button", { name: /Try Again/ }));
    expect(await screen.findByText("page content")).toBeInTheDocument();
  });

  it("resets when the visitor navigates to another page", async () => {
    renderBoundary(<Fragile error={new Error("boom")} />);
    await heading("Something went wrong on our side.");

    fireEvent.click(screen.getByRole("link", { name: "Go Home" }));
    expect(await screen.findByText("home content")).toBeInTheDocument();
  });

  it("uses the standalone staff layout for a staff address", async () => {
    renderBoundary(<Fragile error={new Error("boom")} />, "/recruiter/jobs");
    await heading("Something went wrong on our side.");
    expect(screen.getByRole("link", { name: "Go Home" })).toHaveAttribute("href", "/recruiter");
    expect(screen.queryByRole("link", { name: "ZPHIREX home" })).not.toBeInTheDocument();
  });

  it("shows a backend request id when there is one, and only a safe one", async () => {
    const withId = new ApiError("Something failed.", 500, "internal_error", [], null, { requestId: "4f1c2a9e-7b1d-4c8e-9f0a-1b2c3d4e5f60" });
    const view = renderBoundary(<Fragile error={withId} />);
    expect(await screen.findByText("4f1c2a9e-7b1d-4c8e-9f0a-1b2c3d4e5f60")).toBeInTheDocument();
    view.unmount();

    const unsafe = new ApiError("Something failed.", 500, "internal_error", [], null, { requestId: "<img src=x onerror=alert(1)>" });
    renderBoundary(<Fragile error={unsafe} />);
    await heading("Something went wrong on our side.");
    expect(screen.queryByText("Reference ID")).not.toBeInTheDocument();
  });
});

function brokenChunk() {
  return lazy(() =>
    Promise.reject(new TypeError("Failed to fetch dynamically imported module: https://app.example/assets/JobsPage-3f2a.js")),
  );
}

describe("lazy chunk failures", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("offers Reload for a new version, and remembers the reload", async () => {
    const reload = vi.spyOn(pageReload, "reload").mockImplementation(() => {});
    const Broken = brokenChunk();
    renderBoundary(
      <Suspense fallback={null}>
        <Broken />
      </Suspense>,
    );

    expect(await heading("A new version of ZPHIREX is available.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Reload/ }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).not.toBeNull();
  });

  it("doesn't offer the reload again right after one (no reload loop)", async () => {
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now() - 5_000));
    const reload = vi.spyOn(pageReload, "reload").mockImplementation(() => {});
    const Broken = brokenChunk();
    renderBoundary(
      <Suspense fallback={null}>
        <Broken />
      </Suspense>,
    );

    expect(await heading("Something went wrong on our side.")).toBeInTheDocument();
    expect(screen.queryByText("A new version of ZPHIREX is available.")).not.toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("during an outage shows the 503 page (not 'new version') and reloads once the API is back", async () => {
    const backend = { up: false };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!backend.up) throw new TypeError("Failed to fetch");
        return new Response("{}", { status: 200 });
      }),
    );
    act(() => reportConnectivityProblem());
    await waitFor(() => expect(getConnectivity().status).toBe("unreachable"));
    const reload = vi.spyOn(pageReload, "reload").mockImplementation(() => {});
    const Broken = brokenChunk();
    const { container } = renderBoundary(
      <Suspense fallback={null}>
        <Broken />
      </Suspense>,
    );

    expect(await heading("ZPHIREX is temporarily unavailable.")).toBeInTheDocument();
    // Stated once: the banner leaves the outage to the page.
    expect(container.querySelector(".connection-banner-region")).toBeEmptyDOMElement();

    backend.up = true;
    await act(async () => {
      await checkConnectivity();
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("in-shell error boundary", () => {
  it("shows the 500 inside the shell, keeping the navigation", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.broken = true;
    render(
      providers(
        <Routes>
          <Route
            path="/recruiter"
            element={
              <AppShell
                brandTitle="ZPHIREX"
                contextLabel="Recruiter Portal"
                sections={[{ items: [{ to: "/recruiter/jobs", label: "Jobs", icon: "jobs" }] }]}
                userName="Rita"
                userRole="Recruiter"
                onSignOut={() => {}}
              />
            }
          >
            <Route path="jobs" element={<Fragile error={new Error("boom")} />} />
          </Route>
        </Routes>,
        "/recruiter/jobs",
      ),
    );

    expect(await heading("Something went wrong on our side.")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Jobs/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Go Home" })).toHaveAttribute("href", "/recruiter");
  });
});

describe("503 page", () => {
  it("is built on the connectivity state: countdown, Retry Now, and the banner steps aside", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    act(() => reportConnectivityProblem());
    await waitFor(() => expect(getConnectivity().status).toBe("unreachable"));
    const retry = vi.fn();
    const { container } = render(
      providers(
        <>
          <ServiceUnavailablePage layout="standalone" onRetry={retry} />
          <ConnectionBanner />
        </>,
      ),
    );

    expect(await heading("ZPHIREX is temporarily unavailable.")).toBeInTheDocument();
    expect(screen.getByText("We're working on restoring the service. Please try again shortly.")).toBeInTheDocument();
    expect(screen.getByText(/Retrying automatically/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Return to Home" })).toHaveAttribute("href", "/");
    expect(container.querySelector(".connection-banner-region")).toBeEmptyDOMElement();

    fireEvent.click(screen.getByRole("button", { name: /Retry Now/ }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("accessibility, themes and layout", () => {
  it("focuses the heading on arrival and keeps actions keyboard-reachable", async () => {
    mockAuth({});
    render(providers(<AppRoutes />, "/no-such-page"));
    const title = await heading("We can't find that page.");
    expect(title).toHaveFocus();
    for (const action of [
      screen.getByRole("link", { name: /Browse Opportunities/ }),
      screen.getByRole("button", { name: /Go Back/ }),
    ]) {
      action.focus();
      expect(action).toHaveFocus();
    }
  });

  it("switches between light and dark with the page's theme control", async () => {
    mockAuth({});
    render(providers(<AppRoutes />, "/no-such-page"));
    await heading("We can't find that page.");
    const before = document.documentElement.dataset.theme;
    fireEvent.click(screen.getByRole("button", { name: /theme|dark|light/i }));
    expect(document.documentElement.dataset.theme).not.toBe(before);
  });

  it("styles both themes, every screen size and reduced motion", () => {
    const errorsCss = readFileSync("src/styles/errors.css", "utf8");
    // Dark palette for both an explicit choice and the OS preference.
    expect(errorsCss).toMatch(/:root\[data-theme="dark"\] \.error-page \{/);
    expect(errorsCss).toMatch(/prefers-color-scheme: dark/);
    // Stacked when narrow, side by side when wide; full-width actions on phones.
    expect(errorsCss).toMatch(/container-type: inline-size/);
    expect(errorsCss).toMatch(/@container \(min-width: 720px\)/);
    expect(errorsCss).toMatch(/@container \(max-width: 440px\)/);
    expect(errorsCss).toMatch(/prefers-reduced-motion: reduce/);
    expect(errorsCss).toMatch(/forced-colors: active/);
  });
});
