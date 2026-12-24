import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import { friendlyMessage } from "../../../lib/apiErrors";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type { OrganizationResponse, UserResponse } from "../../../types/auth";
import * as authApi from "../../auth/api";
import { controlCenterApi } from "../controlCenter/api";
import { SelectedOrganizationProvider } from "../controlCenter/SelectedOrganization";
import { OrganizationsPage } from "./OrganizationsPage";

vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ accessToken: "sa-token", user: { id: "sa", roles: ["SUPER_ADMIN"] } }),
}));

const NOW = new Date().toISOString();

const org: OrganizationResponse = {
  id: "org-1",
  name: "Acme Corp",
  slug: "acme",
  status: "ACTIVE",
  careers_contact_email: null,
  created_at: NOW,
};

const admin: UserResponse = {
  id: "oa-1",
  organization_id: "org-1",
  email: "admin@acme.dev",
  full_name: "Ada Admin",
  is_active: true,
  created_at: NOW,
  roles: ["ORG_ADMIN"],
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SelectedOrganizationProvider>
          <OrganizationsPage />
        </SelectedOrganizationProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

async function openAdmins() {
  fireEvent.click(await screen.findByRole("button", { name: "Manage org admins of Acme Corp" }));
  return within(await screen.findByRole("dialog"));
}

async function submitReset(admins: ReturnType<typeof within>) {
  fireEvent.click(await admins.findByRole("button", { name: "Reset password for Ada Admin" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Reset password" }));
  fireEvent.change(dialog.getByLabelText(/^New password/), { target: { value: "BrandNewPass42" } });
  fireEvent.change(dialog.getByLabelText("Confirm new password"), {
    target: { value: "BrandNewPass42" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Reset password" }));
  return dialog;
}

describe("OrganizationsPage: Org Admin password reset", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(authApi, "listOrganizations").mockResolvedValue([org]);
    vi.spyOn(controlCenterApi, "directory").mockResolvedValue([]);
  });

  it("lists the organization's admins, each with a reset action", async () => {
    const list = vi.spyOn(authApi, "listOrganizationAdmins").mockResolvedValue([admin]);
    renderPage();

    const dialog = await openAdmins();

    expect(await dialog.findByText("Ada Admin")).toBeInTheDocument();
    expect(dialog.getByText("admin@acme.dev")).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith("org-1", "sa-token");
    expect(dialog.getByRole("button", { name: "Reset password for Ada Admin" })).toBeInTheDocument();
  });

  it("resets an admin's password, sending only the new password", async () => {
    vi.spyOn(authApi, "listOrganizationAdmins").mockResolvedValue([admin]);
    const reset = vi.spyOn(authApi, "resetOrganizationAdminPassword").mockResolvedValue(undefined);
    renderPage();

    await submitReset(await openAdmins());

    await waitFor(() =>
      expect(reset).toHaveBeenCalledWith(
        "org-1",
        "oa-1",
        { new_password: "BrandNewPass42" },
        "sa-token",
      ),
    );
    expect(await screen.findByText("Ada Admin's password was reset.")).toBeInTheDocument();
  });

  it("shows the server's error and keeps the dialog open", async () => {
    vi.spyOn(authApi, "listOrganizationAdmins").mockResolvedValue([admin]);
    vi.spyOn(authApi, "resetOrganizationAdminPassword").mockRejectedValue(
      new ApiError("Organization admin not found.", 404, "not_found"),
    );
    renderPage();

    const dialog = await submitReset(await openAdmins());

    expect(await dialog.findByText("Organization admin not found.")).toBeInTheDocument();
  });
});

describe("OrganizationsPage: register a new organization — errors", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(authApi, "listOrganizations").mockResolvedValue([org]);
    vi.spyOn(controlCenterApi, "directory").mockResolvedValue([]);
  });

  function validation(details: { field: string; message: string }[]) {
    return new ApiError(
      friendlyMessage({ status: 422, code: "validation_error", message: "Request validation failed.", details }),
      422,
      "validation_error",
      details,
    );
  }

  it("shows each problem under its field, with a summary that takes focus", async () => {
    vi.spyOn(authApi, "createOrganization").mockRejectedValue(
      validation([
        { field: "slug", message: "String should match pattern '^[a-z0-9]+(-[a-z0-9]+)*$'" },
        { field: "admin_password", message: "String should have at least 10 characters" },
      ]),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Create organization" }));

    const summary = await screen.findByRole("group", { name: "Please fix 2 problems before continuing" });
    expect(summary).toHaveFocus();
    const password = screen.getByLabelText("Admin temporary password");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAccessibleDescription("Use at least 10 characters. At least 10 characters.");
    expect(screen.getByLabelText("Slug")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText(/Please check the form/)).not.toBeInTheDocument();
  });

  it("holds the button for the admin rate limit's wait and says when to retry", async () => {
    const create = vi.spyOn(authApi, "createOrganization").mockRejectedValue(
      new ApiError(
        "Too many administrative changes in a short time. Wait a minute and try again.",
        429,
        "admin_rate_limited",
        [],
        null,
        { retryAfterSeconds: 45 },
      ),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Create organization" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("You can try again in 45 seconds.");
    expect(screen.getByRole("button", { name: /^Create organization \(0:(45|44)\)$/ })).toBeDisabled();
    expect(create).toHaveBeenCalledTimes(1);
  });
});
