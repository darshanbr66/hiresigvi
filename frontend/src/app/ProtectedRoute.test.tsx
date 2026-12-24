import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as auth from "../features/auth/AuthContext";
import { getConnectivity, reportConnectivityProblem, resetConnectivityForTests } from "../lib/connectivity";
import { STILL_WORKING_AFTER_MS } from "../shared/hooks/useStillWorking";
import { SIDEBAR_COLLAPSED_KEY } from "./sidebarPreference";
import { ThemeProvider } from "../features/theme/ThemeContext";
import { ProtectedRoute } from "./ProtectedRoute";

type AuthValue = ReturnType<typeof auth.useAuth>;

function mockAuth(overrides: Partial<AuthValue>) {
  const value: AuthValue = {
    status: "authenticated",
    user: null,
    accessToken: null,
    isSuperAdmin: false,
    login: vi.fn(),
    logout: vi.fn(),
    retrySession: vi.fn(),
    ...overrides,
  };
  vi.spyOn(auth, "useAuth").mockReturnValue(value);
  return value;
}

function renderAt(path: string, requireSuperAdmin = false) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/recruiter/login" element={<p>login page</p>} />
          <Route path="/admin" element={<p>admin home</p>} />
          <Route
            path="/recruiter"
            element={
              <ProtectedRoute requireSuperAdmin={requireSuperAdmin}>
                <p>protected content</p>
              </ProtectedRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe("ProtectedRoute", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows the outage state, not the sign-in page, when the session can't be checked", () => {
    const value = mockAuth({ status: "unreachable" });
    renderAt("/recruiter");

    // The branded 503 page, built on the connectivity state.
    expect(
      screen.getByRole("heading", { level: 1, name: "ZPHIREX is temporarily unavailable." }),
    ).toBeInTheDocument();
    expect(screen.getByText(/still signed in/i)).toBeInTheDocument();
    expect(screen.queryByText("protected content")).not.toBeInTheDocument();
    expect(screen.queryByText("login page")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry Now" }));
    expect(value.retrySession).toHaveBeenCalledTimes(1);
  });

  it("still sends a signed-out visitor to sign in", () => {
    mockAuth({ status: "unauthenticated" });
    renderAt("/recruiter");
    expect(screen.getByText("login page")).toBeInTheDocument();
  });

  it("keeps the role redirect: a super admin in the recruiter app goes to /admin", () => {
    mockAuth({ status: "authenticated", isSuperAdmin: true });
    renderAt("/recruiter");
    expect(screen.getByText("admin home")).toBeInTheDocument();
  });

  describe("while the session is being restored", () => {
    afterEach(() => {
      resetConnectivityForTests();
      vi.unstubAllGlobals();
      vi.useRealTimers();
      localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
    });

    it("shows a shell-shaped skeleton — not the sign-in page, an error or the page", () => {
      mockAuth({ status: "loading" });
      const { container } = renderAt("/recruiter");

      expect(screen.getByRole("status", { name: "Restoring your session" })).toBeInTheDocument();
      expect(container.querySelector(".app-shell.app-shell-recruiter .sidebar")).not.toBeNull();
      expect(container.querySelector(".topbar")).toHaveAttribute("aria-hidden", "true");
      expect(document.documentElement.dataset.surface).toBe("dashboard");
      expect(screen.queryByText("login page")).not.toBeInTheDocument();
      expect(screen.queryByText("protected content")).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
      expect(screen.queryByText(/Loading session/)).not.toBeInTheDocument();
    });

    it("matches the admin shell and a collapsed sidebar preference", () => {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, "true");
      mockAuth({ status: "loading" });
      const { container, unmount } = renderAt("/recruiter", true);

      expect(container.querySelector(".app-shell-admin .sidebar.sidebar-admin.sidebar-collapsed")).not.toBeNull();
      unmount();
      expect(document.documentElement.dataset.surface).toBeUndefined();
    });

    it("adds a quiet 'still restoring' note only after ~8 seconds", () => {
      vi.useFakeTimers();
      mockAuth({ status: "loading" });
      renderAt("/recruiter");

      expect(screen.queryByText(/Still restoring your session/)).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(STILL_WORKING_AFTER_MS));
      expect(screen.getByText(/Still restoring your session/)).toBeInTheDocument();
      expect(screen.getByRole("status", { name: "Restoring your session" })).toBeInTheDocument();
    });

    it("during an outage, the page area says it can't load yet — still no sign-in or error", async () => {
      Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
      resetConnectivityForTests();
      vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
      mockAuth({ status: "loading" });
      renderAt("/recruiter");

      act(() => reportConnectivityProblem());
      await waitFor(() => expect(getConnectivity().status).toBe("unreachable"));

      expect(screen.getByText("Your workspace can't load right now")).toBeInTheDocument();
      expect(screen.queryByText(/Still restoring/)).not.toBeInTheDocument();
      expect(screen.queryByText("login page")).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
});
