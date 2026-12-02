import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import { ToastProvider } from "../../../shared/components/ToastContext";
import * as authApi from "../../auth/api";
import { AccountPage } from "./AccountPage";

const { logout, navigate } = vi.hoisted(() => ({
  logout: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({
    accessToken: "sa-token",
    user: {
      id: "sa",
      full_name: "Platform Admin",
      email: "sa@platform.dev",
      roles: ["SUPER_ADMIN"],
    },
    logout,
  }),
}));

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <AccountPage />
      </ToastProvider>
    </MemoryRouter>,
  );
}

function fill(current: string, next: string, confirm: string) {
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: current } });
  fireEvent.change(screen.getByLabelText(/^New password/), { target: { value: next } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: confirm } });
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
}

describe("AccountPage (Super Admin changes own password)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    logout.mockReset().mockResolvedValue(undefined);
    navigate.mockReset();
  });

  it("validates before calling the server", async () => {
    const change = vi.spyOn(authApi, "changeOwnAdminPassword").mockResolvedValue(undefined);
    renderPage();

    fill("OldPassword12", "short", "short");
    expect(await screen.findByText(/at least 10 characters\./)).toBeInTheDocument();
    fill("OldPassword12", "BrandNewPass42", "Mismatch12345");
    expect(await screen.findByText("The two new passwords don't match.")).toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it("changes the password, then signs out to the sign-in page", async () => {
    const change = vi.spyOn(authApi, "changeOwnAdminPassword").mockResolvedValue(undefined);
    renderPage();

    fill("OldPassword12", "BrandNewPass42", "BrandNewPass42");

    await waitFor(() =>
      expect(change).toHaveBeenCalledWith(
        { current_password: "OldPassword12", new_password: "BrandNewPass42" },
        "sa-token",
      ),
    );
    await waitFor(() => expect(logout).toHaveBeenCalled());
    expect(navigate).toHaveBeenCalledWith("/recruiter/login", { replace: true });
  });

  it("shows a wrong current password and stays signed in", async () => {
    vi.spyOn(authApi, "changeOwnAdminPassword").mockRejectedValue(
      new ApiError("Your current password is incorrect.", 422, "invalid_current_password"),
    );
    renderPage();

    fill("WrongPassword1", "BrandNewPass42", "BrandNewPass42");

    expect(await screen.findByText("Your current password is incorrect.")).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
  });
});
