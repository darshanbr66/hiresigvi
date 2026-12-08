import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type {
  AdminOrganization,
  LegacyCandidate,
  LifecycleIdentity,
  OrganizationStats,
} from "../../../types/controlCenter";
import { controlCenterApi } from "./api";
import { LegacyRecoveryPage } from "./LegacyRecoveryPage";
import { SelectedOrganizationProvider } from "./SelectedOrganization";

const auth = vi.hoisted(() => ({
  value: {
    accessToken: "sa-token" as string | null,
    user: { id: "sa", full_name: "Root", roles: ["SUPER_ADMIN"] },
    status: "authenticated",
    isSuperAdmin: true,
  },
}));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => auth.value }));

const NOW = new Date().toISOString();
const ORG: AdminOrganization = {
  id: "org-1",
  name: "Acme Corp",
  slug: "acme",
  status: "ACTIVE",
  careers_contact_email: null,
  created_at: NOW,
};
const OTHER: AdminOrganization = { ...ORG, id: "org-2", name: "Beta Ltd", slug: "beta" };
const stats = (organization: AdminOrganization): OrganizationStats => ({
  organization,
  users: 1,
  active_users: 1,
  candidates: 1,
  applications: 1,
  open_jobs: 1,
  pending_file_cleanups: 0,
});

const IDENTITY: LifecycleIdentity = {
  id: "id-legacy",
  reference: "LC-LEGACY0001",
  fingerprint_prefix: "abcd1234",
  has_phone_fingerprint: true,
  profile_exists: false,
  current_candidate_id: null,
  legacy_candidate_id: "cand-1",
  total_applications: 1,
  total_deletions: 1,
  total_reapplications: 0,
  total_reapply_permissions_granted: 1,
  reapply_permission: "GRANTED",
  first_application_at: NOW,
  last_application_at: NOW,
  last_deleted_at: NOW,
  last_event_at: NOW,
  created_at: NOW,
};

function legacy(overrides: Partial<LegacyCandidate> = {}): LegacyCandidate {
  return {
    candidate_id: "cand-1",
    full_name: "Test Archived Person",
    deleted_at: NOW,
    application_count: 2,
    reapply_permission: "PENDING",
    eligibility: "eligible",
    identity: null,
    ...overrides,
  };
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter>
          <SelectedOrganizationProvider>
            <LegacyRecoveryPage />
          </SelectedOrganizationProvider>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("zphirex-control-center-org", JSON.stringify(ORG));
  vi.spyOn(controlCenterApi, "directory").mockResolvedValue([stats(ORG), stats(OTHER)]);
  vi.spyOn(controlCenterApi, "recordSelection").mockResolvedValue(undefined);
  vi.spyOn(controlCenterApi, "events").mockResolvedValue({ items: [], total: 0 });
});
afterEach(() => vi.restoreAllMocks());

describe("LegacyRecoveryPage", () => {
  it("lists archived candidates with their details, permission and eligibility", async () => {
    const list = vi.spyOn(controlCenterApi, "legacyCandidates").mockResolvedValue([
      legacy(),
      legacy({
        candidate_id: "cand-2",
        full_name: "Second Archived",
        application_count: 1,
        reapply_permission: "USED",
        eligibility: "recovered",
        identity: { ...IDENTITY, id: "id-2", reapply_permission: "USED", current_candidate_id: "live-2" },
      }),
    ]);
    renderPage();

    const row = (await screen.findByText("Test Archived Person")).closest("tr") as HTMLElement;
    expect(list).toHaveBeenCalledWith("sa-token", "org-1");
    expect(within(row).getByText("cand-1")).toBeInTheDocument();
    expect(within(row).getByText("2")).toBeInTheDocument();
    expect(within(row).getByText("Awaiting permission")).toBeInTheDocument();
    expect(within(row).getByText("Eligible")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Grant reapplication" })).toBeInTheDocument();

    const returned = screen.getByText("Second Archived").closest("tr") as HTMLElement;
    expect(within(returned).getByText("Returned")).toBeInTheDocument();
    // A spent grant offers neither grant nor revoke, only the history.
    expect(within(returned).queryByRole("button", { name: "Grant reapplication" })).toBeNull();
    expect(within(returned).queryByRole("button", { name: "Revoke" })).toBeNull();
    expect(within(returned).getByRole("button", { name: "History" })).toBeInTheDocument();
  });

  it("grants after confirmation and refreshes the list", async () => {
    const list = vi
      .spyOn(controlCenterApi, "legacyCandidates")
      .mockResolvedValueOnce([legacy()])
      .mockResolvedValue([legacy({ reapply_permission: "GRANTED", identity: IDENTITY })]);
    const grant = vi.spyOn(controlCenterApi, "legacyGrant").mockResolvedValue({ identity: IDENTITY, changed: true });
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Grant reapplication" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/archived profile and its 2 application\(s\) are kept unchanged/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Grant" }));

    await waitFor(() => expect(grant).toHaveBeenCalledWith("sa-token", "org-1", "cand-1"));
    expect(await screen.findByText("Reapply permission granted.")).toBeInTheDocument();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "Revoke" })).toBeInTheDocument();
  });

  it("revokes an unused grant", async () => {
    vi.spyOn(controlCenterApi, "legacyCandidates").mockResolvedValue([
      legacy({ reapply_permission: "GRANTED", identity: IDENTITY }),
    ]);
    const revoke = vi
      .spyOn(controlCenterApi, "legacyRevoke")
      .mockResolvedValue({ identity: { ...IDENTITY, reapply_permission: "REVOKED" }, changed: true });
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Revoke" }));

    await waitFor(() => expect(revoke).toHaveBeenCalledWith("sa-token", "org-1", "cand-1"));
    expect(await screen.findByText("Reapply permission revoked.")).toBeInTheDocument();
  });

  it("shows the server's refusal and offers no grant when a live profile holds the email", async () => {
    vi.spyOn(controlCenterApi, "legacyCandidates").mockResolvedValue([
      legacy({ candidate_id: "cand-3", full_name: "Blocked Person", eligibility: "live_profile_exists" }),
      legacy(),
    ]);
    vi.spyOn(controlCenterApi, "legacyGrant").mockRejectedValue(
      new ApiError("A live candidate profile already uses this email address.", 409, "live_profile_exists"),
    );
    renderPage();

    const blocked = (await screen.findByText("Blocked Person")).closest("tr") as HTMLElement;
    expect(within(blocked).getByText("Live profile exists")).toBeInTheDocument();
    expect(within(blocked).queryByRole("button", { name: "Grant reapplication" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Grant reapplication" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Grant" }));
    expect(await screen.findByText("A live candidate profile already uses this email address.")).toBeInTheDocument();
  });

  it("only ever asks for the selected organization's candidates", async () => {
    const list = vi
      .spyOn(controlCenterApi, "legacyCandidates")
      .mockImplementation(async (_token, organizationId) =>
        organizationId === "org-1" ? [legacy()] : [],
      );
    renderPage();
    expect(await screen.findByText("Test Archived Person")).toBeInTheDocument();

    const picker = await screen.findByRole("combobox", { name: "Choose organization" });
    await within(picker).findByText("Beta Ltd (beta)");
    fireEvent.change(picker, { target: { value: "org-2" } });

    expect(await screen.findByText("No archived candidates in this organization.")).toBeInTheDocument();
    expect(screen.queryByText("Test Archived Person")).toBeNull();
    expect(list).toHaveBeenLastCalledWith("sa-token", "org-2");
  });
});
