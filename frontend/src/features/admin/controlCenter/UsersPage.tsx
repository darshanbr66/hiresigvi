import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Pagination } from "../../../shared/components/Pagination";
import { useToast } from "../../../shared/components/ToastContext";
import type { AdminUser } from "../../../types/controlCenter";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";
import { useSelectedOrganization } from "./SelectedOrganization";
import { Toggle } from "./Toggle";
import { formatDateTime, PageHeader, Pill, QueryState } from "./ui";
import { describeErrorWithWait } from "../../../lib/describeError";

const PAGE_SIZE = 50;

/** Staff accounts across the platform. Activation and role changes go
 * through each organization's own rules (never its last Org Admin), and the
 * last active platform administrator can never be deactivated. */
export function UsersPage() {
  const { accessToken, user: me } = useAuth();
  const { organization } = useSelectedOrganization();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [scope, setScope] = useState<"all" | "selected" | "platform">("all");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const params = {
    q: search || undefined,
    organization_id: scope === "selected" ? organization?.id : undefined,
    super_admins_only: scope === "platform" || undefined,
    offset: (page - 1) * PAGE_SIZE,
    limit: PAGE_SIZE,
  };
  const users = useQuery({
    queryKey: ["control-center", "users", params],
    queryFn: () => controlCenterApi.users(accessToken as string, params),
    enabled: accessToken !== null,
    placeholderData: (previous) => previous,
  });
  const roles = useQuery({
    queryKey: ["control-center", "roles"],
    queryFn: () => controlCenterApi.roles(accessToken as string),
    enabled: accessToken !== null,
  });
  const tenantRoles = roles.data?.filter((r) => !r.is_platform_role).map((r) => r.name) ?? [];

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["control-center", "users"] });
  const setActive = useMutation({
    mutationFn: (args: { user: AdminUser; active: boolean }) =>
      controlCenterApi.setUserActive(accessToken as string, args.user.id, args.active),
    onSuccess: (user) => {
      showToast(`${user.full_name} is now ${user.is_active ? "active" : "deactivated"}.`, "success");
      refresh();
    },
    onError: (error) => showToast(describeErrorWithWait(error, "The account could not be changed."), "error"),
  });
  const setRole = useMutation({
    mutationFn: (args: { user: AdminUser; role: string }) =>
      controlCenterApi.setUserRole(accessToken as string, args.user.id, args.role),
    onSuccess: (user) => {
      showToast(`${user.full_name}'s role is now ${user.roles.join(", ")}.`, "success");
      refresh();
    },
    onError: (error) => showToast(describeErrorWithWait(error, "The role could not be changed."), "error"),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setSearch(q.trim());
  }

  return (
    <div className="stack-lg">
      <PageHeader title="Users & Roles" description="Staff and platform administrator accounts, their roles and status." />
      <section className="card">
        <form className="cc-filters" onSubmit={submit}>
          <input aria-label="Search users" placeholder="Name or email" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Scope" value={scope} onChange={(e) => { setScope(e.target.value as typeof scope); setPage(1); }}>
            <option value="all">All organizations</option>
            <option value="selected" disabled={!organization}>
              {organization ? `Only ${organization.name}` : "Selected organization (none)"}
            </option>
            <option value="platform">Platform administrators</option>
          </select>
          <button type="submit" className="btn btn-primary btn-sm">
            Search
          </button>
        </form>
        <QueryState isPending={users.isPending} error={users.error} label="users">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Organization</th>
                  <th>Role</th>
                  <th>Last login</th>
                  <th>Active</th>
                </tr>
              </thead>
              <tbody>
                {users.data?.items.map((u) => (
                  <tr key={u.id}>
                    <td>
                      {u.full_name}
                      <div className="cc-meta">{u.email}</div>
                    </td>
                    <td>{u.is_platform_admin ? <Pill tone="blue">Platform</Pill> : <code>{u.organization_slug}</code>}</td>
                    <td>
                      {u.is_platform_admin ? (
                        u.roles.join(", ")
                      ) : (
                        <select
                          aria-label={`Role of ${u.full_name}`}
                          value={u.roles[0] ?? ""}
                          disabled={setRole.isPending}
                          onChange={(e) => setRole.mutate({ user: u, role: e.target.value })}
                        >
                          {tenantRoles.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td>{formatDateTime(u.last_login_at)}</td>
                    <td>
                      <Toggle
                        label={`${u.full_name} active`}
                        checked={u.is_active}
                        disabled={u.id === me?.id}
                        pending={setActive.isPending && setActive.variables?.user.id === u.id}
                        onChange={(active) => setActive.mutate({ user: u, active })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {users.data && <Pagination page={page} pageSize={PAGE_SIZE} total={users.data.total} onPageChange={setPage} noun="users" />}
        </QueryState>
      </section>
      <section className="card">
        <h2>Roles and permissions</h2>
        <p className="muted">Role definitions are seeded by migrations and are read-only here.</p>
        <QueryState isPending={roles.isPending} error={roles.error} label="roles">
          <div className="cc-role-grid">
            {roles.data?.map((role) => (
              <article key={role.name} className="cc-role">
                <h3>
                  {role.name} {role.is_platform_role && <Pill tone="blue">Platform</Pill>}
                </h3>
                <p className="cc-meta">{role.user_count} account(s)</p>
                <p className="cc-meta">{role.permissions.length ? role.permissions.join(", ") : "No tenant permissions"}</p>
              </article>
            ))}
          </div>
        </QueryState>
      </section>
    </div>
  );
}
