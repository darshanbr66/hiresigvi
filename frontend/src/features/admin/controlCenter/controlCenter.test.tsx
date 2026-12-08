import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProtectedRoute } from "../../../app/ProtectedRoute";
import { ApiError } from "../../../lib/apiClient";
import { ToastProvider } from "../../../shared/components/ToastContext";
import type {
  AdminOrganization,
  LifecycleIdentity,
  LifecycleTotals,
  OrganizationStats,
  Setting,
} from "../../../types/controlCenter";
import { controlCenterApi } from "./api";
import { LifecyclePage } from "./LifecyclePage";
import { SelectedOrganizationProvider } from "./SelectedOrganization";
import { SettingsPage } from "./SettingsPage";
import { BackupsPage, JobsPage } from "./SystemPages";
import { Toggle } from "./Toggle";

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
const STATS: OrganizationStats = {
  organization: ORG,
  users: 3,
  active_users: 3,
  candidates: 4,
  applications: 5,
  open_jobs: 1,
  pending_file_cleanups: 0,
};

function setting(overrides: Partial<Setting>): Setting {
  return {
    key: "reapply.cooldown_enforced",
    scope: "ORGANIZATION",
    tone: "NORMAL",
    label: "Enforce the reapply waiting period",
    description: "d",
    effect: "e",
    default: true,
    value: true,
    is_default: true,
    organization_id: ORG.id,
    updated_at: null,
    updated_by_email: null,
    available: true,
    unavailable_reason: null,
    ...overrides,
  };
}

function renderWith(ui: ReactNode, path = "/") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <SelectedOrganizationProvider>{ui}</SelectedOrganizationProvider>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  auth.value = { ...auth.value, accessToken: "sa-token", isSuperAdmin: true, status: "authenticated" };
  vi.spyOn(controlCenterApi, "directory").mockResolvedValue([STATS]);
  vi.spyOn(controlCenterApi, "recordSelection").mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("Toggle", () => {
  it("is an accessible switch whose colour class follows its state", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Toggle label="Maintenance" checked={false} onChange={onChange} />);
    const sw = screen.getByRole("switch", { name: "Maintenance" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw).toHaveClass("cc-toggle-off");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);

    rerender(<Toggle label="Maintenance" checked onChange={onChange} />);
    expect(screen.getByRole("switch")).toHaveClass("cc-toggle-on");
    rerender(<Toggle label="Maintenance" checked tone="RESTRICTIVE" onChange={onChange} />);
    expect(screen.getByRole("switch")).toHaveClass("cc-toggle-warning");
    rerender(<Toggle label="Maintenance" checked={false} tone="RESTRICTIVE" onChange={onChange} />);
    expect(screen.getByRole("switch")).toHaveClass("cc-toggle-idle");
    rerender(<Toggle label="Maintenance" checked pending onChange={onChange} />);
    expect(screen.getByRole("switch")).toHaveClass("cc-toggle-pending");
    expect(screen.getByRole("switch")).toBeDisabled();
    rerender(<Toggle label="Maintenance" checked={false} disabled onChange={onChange} />);
    expect(screen.getByRole("switch")).toHaveClass("cc-toggle-unavailable");
  });
});

describe("SettingsPage", () => {
  it("persists a switch through the API without a confirmation dialog", async () => {
    vi.spyOn(controlCenterApi, "settings").mockResolvedValue([
      setting({ key: "platform.maintenance_mode", scope: "PLATFORM", tone: "RESTRICTIVE", label: "Maintenance mode", value: false, organization_id: null }),
    ]);
    const update = vi
      .spyOn(controlCenterApi, "updateSetting")
      .mockResolvedValue(setting({ key: "platform.maintenance_mode", scope: "PLATFORM", tone: "RESTRICTIVE", label: "Maintenance mode", value: true, organization_id: null, is_default: false }));
    renderWith(<SettingsPage />);

    const sw = await screen.findByRole("switch", { name: "Maintenance mode" });
    fireEvent.click(sw);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(update).toHaveBeenCalledWith("sa-token", "platform.maintenance_mode", true, null));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Maintenance mode" })).toHaveAttribute("aria-checked", "true"));
    expect(await screen.findByText("Maintenance mode is now on.")).toBeInTheDocument();
  });

  it("puts the switch back and reports the error when saving fails", async () => {
    vi.spyOn(controlCenterApi, "settings").mockResolvedValue([setting({ value: true })]);
    localStorage.setItem("zphirex-control-center-org", JSON.stringify(ORG));
    let reject: (e: unknown) => void = () => undefined;
    const update = vi
      .spyOn(controlCenterApi, "updateSetting")
      .mockReturnValue(new Promise((_, r) => (reject = r)));
    renderWith(<SettingsPage />);

    const sw = await screen.findByRole("switch", { name: "Enforce the reapply waiting period" });
    fireEvent.click(sw);
    // Optimistic: the new state shows at once while the request is in flight.
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "false"));
    expect(sw).toHaveClass("cc-toggle-pending");
    expect(update).toHaveBeenCalledWith("sa-token", "reapply.cooldown_enforced", false, "org-1");

    reject(new ApiError("Database unavailable.", 500, "internal_error"));
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "true"));
    expect(await screen.findByText("Database unavailable.")).toBeInTheDocument();
  });
});

describe("LifecyclePage", () => {
  const totals: LifecycleTotals = {
    identities: 1,
    total_applications: 2,
    total_deletions: 1,
    total_reapplications: 1,
    total_reapply_permissions_granted: 1,
    permissions_open: 0,
    reapply_blocked: 0,
  };
  const identity: LifecycleIdentity = {
    id: "id-1",
    reference: "LC-ABCD1234",
    fingerprint_prefix: "abcd1234",
    has_phone_fingerprint: true,
    profile_exists: false,
    current_candidate_id: null,
    total_applications: 2,
    total_deletions: 1,
    total_reapplications: 1,
    total_reapply_permissions_granted: 1,
    reapply_permission: "REVOKED",
    first_application_at: NOW,
    last_application_at: NOW,
    last_deleted_at: NOW,
    last_event_at: NOW,
    created_at: NOW,
  };

  it("asks for an organization first, then shows its counters and records", async () => {
    vi.spyOn(controlCenterApi, "lifecycleTotals").mockResolvedValue(totals);
    const search = vi.spyOn(controlCenterApi, "searchIdentities").mockResolvedValue({ items: [identity], total: 1 });
    renderWith(<LifecyclePage />);

    expect(screen.getByText("Select an organization")).toBeInTheDocument();
    const picker = await screen.findByRole("combobox", { name: "Choose organization" });
    await within(picker).findByText("Acme Corp (acme)");
    fireEvent.change(picker, { target: { value: "org-1" } });

    expect(await screen.findByText("LC-ABCD1234")).toBeInTheDocument();
    expect(screen.getByText("Applications submitted")).toBeInTheDocument();
    expect(search).toHaveBeenCalledWith("sa-token", "org-1", expect.objectContaining({ offset: 0, limit: 25 }));
    expect(controlCenterApi.recordSelection).toHaveBeenCalledWith("sa-token", "org-1");
    // The record is shown as deleted, never with personal details.
    expect(screen.getByText("Deleted")).toBeInTheDocument();
  });

  it("grants reapply permission from a record's history", async () => {
    localStorage.setItem("zphirex-control-center-org", JSON.stringify(ORG));
    vi.spyOn(controlCenterApi, "lifecycleTotals").mockResolvedValue(totals);
    vi.spyOn(controlCenterApi, "searchIdentities").mockResolvedValue({ items: [identity], total: 1 });
    vi.spyOn(controlCenterApi, "identity").mockResolvedValue({ identity, events: [] });
    const grant = vi
      .spyOn(controlCenterApi, "grant")
      .mockResolvedValue({ identity: { ...identity, reapply_permission: "GRANTED" }, changed: true });
    renderWith(<LifecyclePage />);

    fireEvent.click(await screen.findByRole("button", { name: "Open LC-ABCD1234" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.click(await dialog.findByRole("button", { name: "Grant permission" }));

    await waitFor(() => expect(grant).toHaveBeenCalledWith("sa-token", "org-1", "id-1"));
    expect(await screen.findByText("Reapply permission granted.")).toBeInTheDocument();
  });

  it("finds an organization by its exact slug", async () => {
    const bySlug = vi.spyOn(controlCenterApi, "bySlug").mockResolvedValue(ORG);
    vi.spyOn(controlCenterApi, "lifecycleTotals").mockResolvedValue(totals);
    vi.spyOn(controlCenterApi, "searchIdentities").mockResolvedValue({ items: [], total: 0 });
    renderWith(<LifecyclePage />);

    fireEvent.change(screen.getByRole("textbox", { name: "Organization slug" }), { target: { value: " ACME " } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));

    await waitFor(() => expect(bySlug).toHaveBeenCalledWith("sa-token", "acme"));
    expect(await screen.findByText("No lifecycle records match.")).toBeInTheDocument();
  });
});

describe("System pages", () => {
  it("never reports a backup as good without a verified status", async () => {
    vi.spyOn(controlCenterApi, "backups").mockResolvedValue({
      state: "not_configured",
      status_file_configured: false,
      detail: "BACKUP_STATUS_FILE is not set.",
      report: {},
      reported_at: null,
    });
    renderWith(<BackupsPage />);
    expect(await screen.findByText("Not configured")).toBeInTheDocument();
    expect(screen.queryByText(/^Ok$/)).not.toBeInTheDocument();
  });

  it("runs a background job on demand", async () => {
    const base = {
      loop_running: true,
      loop_started_at: NOW,
      last_tick_at: NOW,
      pending_reminders: 0,
      overdue_reminders: 0,
      cleanup: { pending: 0, resolved: 0, exhausted: 0 },
      queue_backend: "in-process",
      background_processing_enabled: true,
      auto_file_cleanup_enabled: true,
    };
    const job = {
      name: "file_cleanup_retry",
      description: "Retry",
      interval_seconds: 300,
      runs: 0,
      failures: 0,
      skipped: 0,
      last_started_at: null,
      last_finished_at: null,
      last_outcome: null,
      last_error_type: null,
      last_result: null,
      running: false,
    };
    vi.spyOn(controlCenterApi, "jobs").mockResolvedValue({ ...base, jobs: [job] });
    const run = vi
      .spyOn(controlCenterApi, "runJob")
      .mockResolvedValue({ ...base, jobs: [{ ...job, runs: 1, last_outcome: "success", last_result: 2, last_finished_at: NOW }] });
    renderWith(<JobsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Run now" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith("sa-token", "file_cleanup_retry"));
    expect(await screen.findByText("File cleanup retry ran (2 processed).")).toBeInTheDocument();
  });
});

describe("Control center route", () => {
  it("sends a non-super-admin away from /admin", async () => {
    auth.value = { ...auth.value, isSuperAdmin: false };
    renderWith(
      <Routes>
        <Route path="/recruiter" element={<p>Recruiter home</p>} />
        <Route
          path="/admin"
          element={
            <ProtectedRoute requireSuperAdmin>
              <p>Control center</p>
            </ProtectedRoute>
          }
        />
      </Routes>,
      "/admin",
    );
    expect(await screen.findByText("Recruiter home")).toBeInTheDocument();
    expect(screen.queryByText("Control center")).not.toBeInTheDocument();
  });
});
