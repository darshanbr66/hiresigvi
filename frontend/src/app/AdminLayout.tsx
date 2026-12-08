import { useNavigate } from "react-router-dom";
import { useAuth } from "../features/auth/AuthContext";
import { SelectedOrganizationProvider } from "../features/admin/controlCenter/SelectedOrganization";
import { AppShell, type NavSection } from "./AppShell";

const SECTIONS: NavSection[] = [
  {
    items: [
      { to: "/admin", label: "Overview", icon: "overview", end: true },
      { to: "/admin/organizations", label: "Organizations", icon: "institution" },
    ],
  },
  {
    label: "Candidates",
    items: [
      { to: "/admin/lifecycle", label: "Candidate Lifecycle", icon: "graph" },
      { to: "/admin/reapply-permissions", label: "Reapplication Permissions", icon: "check" },
      { to: "/admin/legacy-recovery", label: "Legacy Candidate Recovery", icon: "candidates" },
    ],
  },
  {
    label: "Access",
    items: [
      { to: "/admin/users", label: "Users & Roles", icon: "team" },
      { to: "/admin/settings", label: "Platform Settings", icon: "settings" },
      { to: "/admin/audit", label: "Audit Logs", icon: "shield" },
    ],
  },
  {
    label: "System",
    items: [
      { to: "/admin/database", label: "Database", icon: "reports" },
      { to: "/admin/storage", label: "MongoDB & GridFS", icon: "inbox" },
      { to: "/admin/backups", label: "Backups", icon: "lock" },
      { to: "/admin/jobs", label: "Background Jobs", icon: "clock" },
      { to: "/admin/email", label: "Email Administration", icon: "email" },
    ],
  },
  {
    items: [{ to: "/admin/account", label: "My account", icon: "user" }],
  },
];

/**
 * Platform-administration shell — structurally separate from the recruiter
 * surface, mirroring the backend's own split between `/api/v1/recruiter/*`
 * and `/api/v1/admin/*` (docs/architecture.md § 5). Platform-level details
 * (organization IDs, tenant/system information) are shown here deliberately
 * — this surface is SUPER_ADMIN only, never seen by ordinary recruiter/org
 * admin users.
 */
export function AdminLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate("/recruiter/login", { replace: true });
  }

  return (
    <SelectedOrganizationProvider>
      <AppShell
      variant="admin"
      brandTitle="Platform Control Center"
      contextLabel="Super Admin"
      sections={SECTIONS}
      userName={user?.full_name}
      userRole="SUPER_ADMIN"
      onSignOut={() => void handleLogout()}
      />
    </SelectedOrganizationProvider>
  );
}
