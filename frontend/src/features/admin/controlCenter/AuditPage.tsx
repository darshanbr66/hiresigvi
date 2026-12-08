import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Pagination } from "../../../shared/components/Pagination";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";
import { dayBound, formatDateTime, humanize, PageHeader, Pill, QueryState } from "./ui";

const PAGE_SIZE = 50;

/** The platform audit trail — append-only in the database (no update or
 * delete is possible, even for a platform administrator). */
export function AuditPage() {
  const { accessToken } = useAuth();
  const [draft, setDraft] = useState({ action: "", actor: "", organization: "", outcome: "", from: "", to: "" });
  const [filters, setFilters] = useState(draft);
  const [page, setPage] = useState(1);

  const directory = useQuery({
    queryKey: ["control-center", "directory", ""],
    queryFn: () => controlCenterApi.directory(accessToken as string),
    enabled: accessToken !== null,
  });
  const actions = useQuery({
    queryKey: ["control-center", "audit-actions"],
    queryFn: () => controlCenterApi.auditActions(accessToken as string),
    enabled: accessToken !== null,
  });
  const params = {
    action: filters.action || undefined,
    actor: filters.actor || undefined,
    organization_id: filters.organization || undefined,
    outcome: filters.outcome || undefined,
    date_from: dayBound(filters.from),
    date_to: dayBound(filters.to, true),
    offset: (page - 1) * PAGE_SIZE,
    limit: PAGE_SIZE,
  };
  const audit = useQuery({
    queryKey: ["control-center", "audit", params],
    queryFn: () => controlCenterApi.audit(accessToken as string, params),
    enabled: accessToken !== null,
    placeholderData: (previous) => previous,
  });
  const orgName = new Map(directory.data?.map((d) => [d.organization.id, d.organization.slug]) ?? []);

  function submit(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setFilters(draft);
  }

  return (
    <div className="stack-lg">
      <PageHeader title="Audit Logs" description="Every platform-administration action: logins, setting changes, grants, revocations, retries and account changes." />
      <form className="cc-filters card" onSubmit={submit}>
        <select aria-label="Action" value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })}>
          <option value="">Any action</option>
          {actions.data?.map((a) => (
            <option key={a} value={a}>
              {humanize(a)}
            </option>
          ))}
        </select>
        <input aria-label="Actor" placeholder="Actor email" value={draft.actor} onChange={(e) => setDraft({ ...draft, actor: e.target.value })} />
        <select aria-label="Organization" value={draft.organization} onChange={(e) => setDraft({ ...draft, organization: e.target.value })}>
          <option value="">Any organization</option>
          {directory.data?.map((d) => (
            <option key={d.organization.id} value={d.organization.id}>
              {d.organization.name}
            </option>
          ))}
        </select>
        <select aria-label="Outcome" value={draft.outcome} onChange={(e) => setDraft({ ...draft, outcome: e.target.value })}>
          <option value="">Any outcome</option>
          <option value="SUCCESS">Success</option>
          <option value="FAILURE">Failure</option>
        </select>
        <label className="cc-inline-field">
          From
          <input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        </label>
        <label className="cc-inline-field">
          To
          <input type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        </label>
        <button type="submit" className="btn btn-primary btn-sm">
          Filter
        </button>
      </form>
      <section className="card">
        <QueryState isPending={audit.isPending} error={audit.error} label="audit logs">
          {audit.data && audit.data.items.length === 0 ? (
            <p className="muted">No audit entries match.</p>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Action</th>
                    <th>Actor</th>
                    <th>Organization</th>
                    <th>Target</th>
                    <th>Outcome</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.data?.items.map((e) => (
                    <tr key={e.id}>
                      <td>{formatDateTime(e.occurred_at)}</td>
                      <td>{humanize(e.action)}</td>
                      <td>
                        {e.actor_email ?? "—"}
                        {e.client_ip && <div className="cc-meta">{e.client_ip}</div>}
                      </td>
                      <td>{e.organization_id ? (orgName.get(e.organization_id) ?? e.organization_id) : "Platform"}</td>
                      <td>{e.target_id ? `${e.target_type ?? ""} ${e.target_id}` : "—"}</td>
                      <td>{e.outcome === "SUCCESS" ? <Pill tone="green">Success</Pill> : <Pill tone="red">Failure</Pill>}</td>
                      <td className="cc-meta">
                        <code>{Object.keys(e.details).length ? JSON.stringify(e.details) : "—"}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {audit.data && (
            <Pagination page={page} pageSize={PAGE_SIZE} total={audit.data.total} onPageChange={setPage} noun="entries" disabled={audit.isFetching} />
          )}
        </QueryState>
      </section>
    </div>
  );
}
