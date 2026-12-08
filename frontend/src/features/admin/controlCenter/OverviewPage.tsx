import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { MetricCard } from "../../../shared/components/MetricCard";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";
import { LifecycleTotalsCards } from "./lifecycleParts";
import { useSelectedOrganization } from "./SelectedOrganization";
import { dayBound, formatDateTime, humanize, PageHeader, Pill, QueryState, type PillTone } from "./ui";

const CONNECTION_TONE: Record<string, PillTone> = { ok: "green", unreachable: "red", not_configured: "grey", not_deployed: "grey" };
const BACKUP_TONE: Record<string, PillTone> = {
  ok: "green",
  offsite_failed: "orange",
  stale: "orange",
  failed: "red",
  unreadable: "red",
  missing: "grey",
  not_configured: "grey",
};

/** The platform at a glance — every figure is computed from live data. */
export function OverviewPage() {
  const { accessToken } = useAuth();
  const { select } = useSelectedOrganization();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const range = { date_from: dayBound(from), date_to: dayBound(to, true) };
  const overview = useQuery({
    queryKey: ["control-center", "overview", range],
    queryFn: () => controlCenterApi.overview(accessToken as string, range),
    enabled: accessToken !== null,
    refetchInterval: 60_000,
  });
  const directory = useQuery({
    queryKey: ["control-center", "directory", ""],
    queryFn: () => controlCenterApi.directory(accessToken as string),
    enabled: accessToken !== null,
  });
  const data = overview.data;

  return (
    <div className="stack-lg">
      <PageHeader
        title="Platform Overview"
        description="Live figures across every organization."
        actions={
          <div className="cc-filters">
            <label className="cc-inline-field">
              From
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="cc-inline-field">
              To
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        }
      />
      <QueryState isPending={overview.isPending} error={overview.error} label="the overview">
        {data && (
          <>
            {data.connectivity.maintenance_mode && (
              <p className="cc-banner cc-banner-orange" role="status">
                Maintenance mode is on — the careers site and staff app are closed. <Link to="/admin/settings">Settings</Link>
              </p>
            )}
            <div className="cc-metrics">
              <MetricCard
                label="Organizations"
                value={data.counts.organizations}
                icon="institution"
                tone="brand"
                context={`${data.counts.active_organizations} active · ${data.counts.suspended_organizations} suspended`}
              />
              <MetricCard
                label="Candidates"
                value={data.counts.candidates}
                icon="candidates"
                context={from || to ? "created in range" : "live profiles"}
              />
              <MetricCard
                label="Applications"
                value={data.counts.applications}
                icon="applications"
                context={from || to ? "submitted in range" : "live"}
              />
              <MetricCard
                label="Staff users"
                value={data.counts.users}
                icon="team"
                context={`${data.counts.active_users} active · ${data.counts.super_admins} platform admins`}
              />
              <MetricCard label="Pending background work" value={data.jobs_pending} icon="clock" tone="info" context="due reminders + cleanups" />
              <MetricCard label="Failed background work" value={data.jobs_failed} icon="x" tone={data.jobs_failed ? "danger" : "neutral"} />
            </div>

            <section className="card">
              <h2>Candidate lifecycle (all organizations)</h2>
              <LifecycleTotalsCards totals={data.lifecycle} />
            </section>

            <div className="cc-grid-2">
              <section className="card">
                <h2>Systems</h2>
                <ul className="cc-status-list">
                  <li>
                    PostgreSQL <Pill tone={CONNECTION_TONE[data.connectivity.database]}>{humanize(data.connectivity.database)}</Pill>
                  </li>
                  <li>
                    MongoDB (GridFS) <Pill tone={CONNECTION_TONE[data.connectivity.mongodb]}>{humanize(data.connectivity.mongodb)}</Pill>
                  </li>
                  <li>
                    Redis <Pill tone="grey">Not deployed</Pill>
                    <span className="cc-meta"> background jobs run in-process</span>
                  </li>
                  <li>
                    Email <Pill tone={data.email.provider.active_mode === "not_configured" ? "red" : "green"}>{humanize(data.email.provider.active_mode)}</Pill>
                    <span className="cc-meta">
                      {" "}
                      {data.email.sent} sent · {data.email.failed + data.email.uncertain} failed/uncertain since {formatDateTime(data.email.since)}
                    </span>
                  </li>
                  <li>
                    Backups <Pill tone={BACKUP_TONE[data.backup_state]}>{humanize(data.backup_state)}</Pill>
                  </li>
                  <li>
                    File cleanups <Pill tone={data.cleanup.pending ? "orange" : "green"}>{data.cleanup.pending} pending</Pill>
                  </li>
                </ul>
              </section>
              <section className="card">
                <h2>Latest errors</h2>
                {data.latest_errors.length === 0 ? (
                  <p className="muted">No recorded failures.</p>
                ) : (
                  <ul className="cc-feed">
                    {data.latest_errors.map((e, i) => (
                      <li key={`${e.source}-${i}`}>
                        <Pill tone="red">{humanize(e.action)}</Pill>
                        <span className="cc-meta">
                          {formatDateTime(e.occurred_at)}
                          {e.organization_slug ? ` · ${e.organization_slug}` : ""}
                          {e.reference ? ` · ${e.reference}` : ""}
                          {e.error ? ` · ${e.error}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <section className="card">
              <h2>Lifecycle by organization</h2>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Organization</th>
                      <th>Applications</th>
                      <th>Deletions</th>
                      <th>Reapplications</th>
                      <th>Grants</th>
                      <th>Blocked</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.lifecycle_by_organization.map((row) => (
                      <tr key={row.organization_id}>
                        <td>
                          {row.organization_name} <code>{row.organization_slug}</code>
                        </td>
                        <td>{row.total_applications}</td>
                        <td>{row.total_deletions}</td>
                        <td>{row.total_reapplications}</td>
                        <td>{row.total_reapply_permissions_granted}</td>
                        <td>{row.reapply_blocked}</td>
                        <td>
                          <Link
                            to="/admin/lifecycle"
                            onClick={() => {
                              const found = directory.data?.find((d) => d.organization.id === row.organization_id);
                              if (found) select(found.organization);
                            }}
                          >
                            Open
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="card">
              <h2>Latest administrative activity</h2>
              {data.latest_admin_activity.length === 0 ? (
                <p className="muted">Nothing recorded yet.</p>
              ) : (
                <ul className="cc-feed">
                  {data.latest_admin_activity.map((e) => (
                    <li key={e.id}>
                      <strong>{humanize(e.action)}</strong>
                      <span className="cc-meta">
                        {" "}
                        {formatDateTime(e.occurred_at)} · {e.actor_email ?? "system"}
                        {e.target_id ? ` · ${e.target_id}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <Link to="/admin/audit">All audit logs</Link>
            </section>
          </>
        )}
      </QueryState>
    </div>
  );
}
