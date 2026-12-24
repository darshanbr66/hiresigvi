import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/apiClient";
import { NETWORK_ERROR_CODE, NETWORK_MESSAGE } from "../../lib/apiErrors";
import { checkConnectivity, getConnectivity, reportConnectivityProblem, resetConnectivityForTests } from "../../lib/connectivity";
import type { UserResponse } from "../../types/auth";
import { ThemeProvider } from "../theme/ThemeContext";
import * as auth from "./AuthContext";
import { LoginPage } from "./LoginPage";

type AuthValue = ReturnType<typeof auth.useAuth>;

/** Whether `/healthz` (the connectivity probe) answers. */
const backend = { up: true };

function mockLogin(login: AuthValue["login"]) {
  vi.spyOn(auth, "useAuth").mockReturnValue({
    status: "unauthenticated",
    user: null,
    accessToken: null,
    isSuperAdmin: false,
    login,
    logout: vi.fn(),
    retrySession: vi.fn(),
  });
}

/** What the API client does when a request gets no answer: report it, so
 * the connectivity check runs, then reject with the network error. */
function noAnswer(): Promise<never> {
  reportConnectivityProblem();
  return Promise.reject(new ApiError(NETWORK_MESSAGE, 0, NETWORK_ERROR_CODE));
}

function renderLogin() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={["/recruiter/login"]}>
        <Routes>
          <Route path="/recruiter/login" element={<LoginPage />} />
          <Route path="/recruiter" element={<p>recruiter home</p>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

function submit() {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "staff@example.test" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("LoginPage errors", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
    resetConnectivityForTests();
    backend.up = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!backend.up) throw new TypeError("Failed to fetch");
        return new Response("{}", { status: 200 });
      }),
    );
  });

  afterEach(() => {
    resetConnectivityForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("doesn't repeat the connection banner's message when the API is down, and signs in once it's back", async () => {
    backend.up = false;
    const login = vi.fn<AuthValue["login"]>(noAnswer);
    mockLogin(login);
    renderLogin();

    submit();
    await waitFor(() => expect(getConnectivity().status).toBe("unreachable"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled());
    // The banner (rendered app-wide) says the API is unreachable; the form
    // doesn't add a red "We couldn't reach the server".
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(NETWORK_MESSAGE)).not.toBeInTheDocument();

    // The connection returns: the old failure doesn't reappear...
    backend.up = true;
    await act(async () => {
      await checkConnectivity();
    });
    expect(getConnectivity().status).toBe("online");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // ...and the form works as normal.
    login.mockResolvedValue({ organization_id: "org-1" } as UserResponse);
    submit();
    expect(await screen.findByText("recruiter home")).toBeInTheDocument();
  });

  it("still shows wrong credentials", async () => {
    mockLogin(vi.fn(() => Promise.reject(new ApiError("Invalid email or password.", 401, "invalid_credentials"))));
    renderLogin();

    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password.");
  });

  it("still shows a credentials error during an outage", async () => {
    backend.up = false;
    act(() => reportConnectivityProblem());
    await waitFor(() => expect(getConnectivity().status).toBe("unreachable"));
    mockLogin(vi.fn(() => Promise.reject(new ApiError("Invalid email or password.", 401, "invalid_credentials"))));
    renderLogin();

    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password.");
  });

  it("shows a network error when the check finds the API reachable (no banner covers it)", async () => {
    mockLogin(vi.fn(noAnswer));
    renderLogin();

    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(NETWORK_MESSAGE);
    expect(getConnectivity().status).toBe("online");
  });
});

describe("LoginPage while the session is restored", () => {
  afterEach(() => vi.restoreAllMocks());

  it("says the session is still being checked, and keeps the form usable", () => {
    vi.spyOn(auth, "useAuth").mockReturnValue({
      status: "loading",
      user: null,
      accessToken: null,
      isSuperAdmin: false,
      login: vi.fn(),
      logout: vi.fn(),
      retrySession: vi.fn(),
    });
    renderLogin();
    expect(screen.getByRole("status")).toHaveTextContent("Checking whether you're already signed in…");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows no such note once it is known nobody is signed in", () => {
    mockLogin(vi.fn());
    renderLogin();
    expect(screen.queryByText(/Checking whether you're already signed in/)).not.toBeInTheDocument();
  });
});
