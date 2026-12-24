import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { MetricCard } from "../../../shared/components/MetricCard";
import { useToast } from "../../../shared/components/ToastContext";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";
import { useSelectedOrganization } from "./SelectedOrganization";
import { formatBytes, formatDateTime, formatRelative, humanize, KeyValue, PageHeader, Pill, QueryState, type PillTone } from "./ui";
import { describeErrorWithWait } from "../../../lib/describeError";

const yesNo = (value: boolean | null, yes = "Yes", no = "No") =>
  value === null ? <Pill tone="grey">Unknown</Pill> : value ? <Pill tone="green">{yes}</Pill> : <Pill tone="red">{no}</Pill>;

// --- Database ----------------------------------------------------------------------------

export function DatabasePage() {
  const { accessToken } = useAuth();
  const db = useQuery({
    queryKey: ["control-center", "database"],
    queryFn: () => controlCenterApi.database(accessToken as string),
    enabled: accessToken !== null,
  });
  return (
    <div className="stack-lg">
      <PageHeader
        title="Database"
        description="PostgreSQL health, schema version and table statistics. Read-only: there is no SQL console by design."
        actions={<button type="button" className="btn btn-ghost btn-sm" onClick={() => void db.refetch()}>Refresh</button>}
      />
      <QueryState isPending={db.isPending} error={db.error} label="database diagnostics">
        {db.data && (
          <>
            <section className="card">
              <KeyValue
                items={[
                  ["Connection", yesNo(db.data.connected, "Connected", `Unreachable${db.data.error_type ? ` (${db.data.error_type})` : ""}`)],
                  ["Server version", db.data.server_version ?? "—"],
                  ["Database size", formatBytes(db.data.database_size_bytes)],
                  ["Migration revision", <code key="rev">{db.data.current_revision ?? "none"}</code>],
                  ["Latest migration in code", <code key="head">{db.data.head_revision ?? "unknown"}</code>],
                  ["Migrations", yesNo(db.data.migrations_up_to_date, "Up to date", "Pending — run alembic upgrade head")],
                  ["pgvector", db.data.pgvector_installed ? <Pill tone="green" key="v">Installed {db.data.pgvector_version}</Pill> : <Pill tone="red" key="v">Not installed</Pill>],
                  [
                    "Connection pool",
                    Object.entries(db.data.pool)
                      .map(([k, v]) => `${k}: ${v ?? "—"}`)
                      .join(" · "),
                  ],
                ]}
              />
            </section>
            <section className="card">
              <h2>Tables</h2>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Table</th>
                      <th>Rows (est.)</th>
                      <th>Size</th>
                      <th>Last autovacuum</th>
                      <th>Last autoanalyze</th>
                    </tr>
                  </thead>
                  <tbody>
                    {db.data.tables.map((t) => (
                      <tr key={t.name}>
                        <td>
                          <code>{t.name}</code>
                        </td>
                        <td>{t.live_rows.toLocaleString()}</td>
                        <td>{formatBytes(t.total_bytes)}</td>
                        <td>{formatDateTime(t.last_autovacuum)}</td>
                        <td>{formatDateTime(t.last_autoanalyze)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </QueryState>
    </div>
  );
}

// --- MongoDB & GridFS --------------------------------------------------------------------

export function StoragePage() {
  const { accessToken } = useAuth();
  const [checkOrphans, setCheckOrphans] = useState(false);
  const storage = useQuery({
    queryKey: ["control-center", "storage", checkOrphans],
    queryFn: () => controlCenterApi.storage(accessToken as string, checkOrphans),
    enabled: accessToken !== null,
  });
  const s = storage.data;
  return (
    <div className="stack-lg">
      <PageHeader
        title="MongoDB & GridFS"
        description="Where uploaded files live, and whether PostgreSQL and GridFS agree. Nothing on this page deletes files."
        actions={
          <button type="button" className="btn btn-ghost btn-sm" disabled={storage.isFetching} onClick={() => (checkOrphans ? void storage.refetch() : setCheckOrphans(true))}>
            {storage.isFetching && checkOrphans ? "Checking…" : "Run orphan diagnostics"}
          </button>
        }
      />
      <QueryState isPending={storage.isPending} error={storage.error} label="storage diagnostics">
        {s && (
          <>
            <section className="card">
              <KeyValue
                items={[
                  ["Active storage provider", <code key="p">{s.active_provider}</code>],
                  ["MongoDB configured", yesNo(s.mongodb_configured)],
                  ["MongoDB connection", s.mongodb_configured ? yesNo(s.mongodb_connected, "Connected", "Not connected") : <Pill tone="grey" key="n">Not configured</Pill>],
                  ["Database", s.mongodb_database ?? "—"],
                  ["GridFS bucket", <code key="b">{s.gridfs_bucket}</code>],
                  ["GridFS files", s.gridfs_files?.toLocaleString() ?? "—"],
                  ["GridFS chunks", s.gridfs_chunks?.toLocaleString() ?? "—"],
                  ["GridFS storage used", formatBytes(s.gridfs_total_bytes)],
                  [
                    "File references in PostgreSQL",
                    Object.entries(s.references_by_provider)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join(" · ") || "none",
                  ],
                ]}
              />
              {s.error_type && <p className="field-error">GridFS query failed ({s.error_type}).</p>}
            </section>
            <section className="card">
              <h2>Orphan diagnostics</h2>
              {!s.orphans_checked ? (
                <p className="muted">
                  Not run yet. It compares every GridFS file id with PostgreSQL's references (read-only).
                  {!s.mongodb_connected && " MongoDB must be connected."}
                </p>
              ) : (
                <KeyValue
                  items={[
                    ["Files no record references", `${s.orphan_files ?? 0} (${formatBytes(s.orphan_bytes)})`],
                    ["Sample", s.orphan_sample.length ? <code key="o">{s.orphan_sample.join(", ")}</code> : "—"],
                    ["Records whose file is missing", s.missing_files === null ? "not checked (scan truncated)" : String(s.missing_files)],
                    ["Sample", s.missing_sample.length ? <code key="m">{s.missing_sample.join(", ")}</code> : "—"],
                    ["Scan", s.orphan_scan_truncated ? <Pill tone="orange" key="t">Truncated at 20,000 files</Pill> : "Complete"],
                  ]}
                />
              )}
            </section>
            <section className="card">
              <h2>Failed file deletions</h2>
              <p>
                <Pill tone={s.cleanup.pending ? "orange" : "green"}>{s.cleanup.pending} pending</Pill>{" "}
                <Pill tone={s.cleanup.exhausted ? "red" : "grey"}>{s.cleanup.exhausted} past automatic retries</Pill>{" "}
                <Pill tone="grey">{s.cleanup.resolved} resolved</Pill>
              </p>
              <p className="cc-meta">
                Retry them per organization in <Link to="/admin/lifecycle">Candidate Lifecycle → File cleanup</Link>.
              </p>
            </section>
          </>
        )}
      </QueryState>
    </div>
  );
}

// --- Backups -----------------------------------------------------------------------------

const BACKUP_TONE: Record<string, PillTone> = {
  ok: "green",
  offsite_failed: "orange",
  stale: "orange",
  failed: "red",
  unreadable: "red",
  missing: "grey",
  not_configured: "grey",
};

function BackupPart({ title, part }: { title: string; part: unknown }) {
  if (!part || typeof part !== "object") return null;
  const entries = Object.entries(part as Record<string, unknown>);
  return (
    <section className="card">
      <h2>{title}</h2>
      <KeyValue
        items={entries.map(([k, v]) => [
          humanize(k),
          k === "bytes" ? formatBytes(Number(v)) : k === "sha256" && v ? <code key={k}>{String(v)}</code> : v === null || v === "" ? "—" : String(v),
        ])}
      />
    </section>
  );
}

export function BackupsPage() {
  const { accessToken } = useAuth();
  const backups = useQuery({
    queryKey: ["control-center", "backups"],
    queryFn: () => controlCenterApi.backups(accessToken as string),
    enabled: accessToken !== null,
  });
  const b = backups.data;
  const r = b?.report ?? {};
  return (
    <div className="stack-lg">
      <PageHeader
        title="Backups"
        description="What the server's backup script last reported. A backup only counts as good when the script verified its checksums."
      />
      <QueryState isPending={backups.isPending} error={backups.error} label="backup status">
        {b && (
          <>
            <section className="card">
              <p>
                <Pill tone={BACKUP_TONE[b.state]}>{humanize(b.state)}</Pill> {b.detail}
              </p>
              {b.state !== "not_configured" && b.state !== "missing" && (
                <KeyValue
                  items={[
                    ["Backup", r.stamp ? String(r.stamp) : "—"],
                    ["Finished", formatDateTime(b.reported_at)],
                    ["Outcome", r.outcome ? humanize(String(r.outcome)) : "—"],
                    ["Failed step", r.failed_step ? String(r.failed_step) : "—"],
                    ["Total size", formatBytes(Number(r.total_bytes ?? 0))],
                    ["Checksums verified", yesNo(r.checksums_verified === true)],
                    ["Location", r.backup_dir ? <code key="d">{String(r.backup_dir)}</code> : "—"],
                  ]}
                />
              )}
              <p className="cc-meta">Backups are run on the server (deploy/vps/scripts/backup.sh); this page never starts or deletes one.</p>
            </section>
            <BackupPart title="PostgreSQL" part={r.postgres} />
            <BackupPart title="MongoDB / GridFS" part={r.mongodb} />
            <BackupPart title="Off-site copy" part={r.offsite} />
            <BackupPart title="Last successful backup" part={r.last_success} />
          </>
        )}
      </QueryState>
    </div>
  );
}

// --- Background jobs ---------------------------------------------------------------------

export function JobsPage() {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const jobs = useQuery({
    queryKey: ["control-center", "jobs"],
    queryFn: () => controlCenterApi.jobs(accessToken as string),
    enabled: accessToken !== null,
    refetchInterval: 30_000,
  });
  const run = useMutation({
    mutationFn: (name: string) => controlCenterApi.runJob(accessToken as string, name),
    onSuccess: (data, name) => {
      queryClient.setQueryData(["control-center", "jobs"], data);
      const job = data.jobs.find((j) => j.name === name);
      showToast(
        job?.last_outcome === "success" ? `${humanize(name)} ran (${job.last_result ?? 0} processed).` : `${humanize(name)} failed (${job?.last_error_type ?? "error"}).`,
        job?.last_outcome === "success" ? "success" : "error",
      );
    },
    onError: (error) => showToast(describeErrorWithWait(error, "The job could not be run."), "error"),
  });
  const j = jobs.data;
  return (
    <div className="stack-lg">
      <PageHeader title="Background Jobs" description="The API's in-process background loop and the work waiting for it." />
      <QueryState isPending={jobs.isPending} error={jobs.error} label="background jobs">
        {j && (
          <>
            <div className="cc-metrics">
              <MetricCard label="Due reminders pending" value={j.pending_reminders} icon="clock" tone="info" />
              <MetricCard label="Overdue reminders" value={j.overdue_reminders} icon="calendar" tone={j.overdue_reminders ? "warn" : "neutral"} />
              <MetricCard label="File cleanups pending" value={j.cleanup.pending} icon="trash" tone={j.cleanup.pending ? "warn" : "neutral"} />
              <MetricCard label="Cleanups past auto-retry" value={j.cleanup.exhausted} icon="x" tone={j.cleanup.exhausted ? "danger" : "neutral"} />
            </div>
            <section className="card">
              <KeyValue
                items={[
                  ["Queue", j.queue_backend],
                  ["Loop", j.loop_running ? <Pill tone="green" key="l">Running</Pill> : <Pill tone="red" key="l">Not running</Pill>],
                  ["Started", formatDateTime(j.loop_started_at)],
                  ["Last tick", `${formatRelative(j.last_tick_at)} (${formatDateTime(j.last_tick_at)})`],
                  ["Background processing", j.background_processing_enabled ? <Pill tone="green" key="b">On</Pill> : <Pill tone="red" key="b">Off</Pill>],
                  ["Automatic file cleanup retry", j.auto_file_cleanup_enabled ? <Pill tone="green" key="a">On</Pill> : <Pill tone="red" key="a">Off</Pill>],
                ]}
              />
              <p className="cc-meta">
                Counters reset when the API restarts. Switches are in <Link to="/admin/settings">Platform Settings</Link>.
              </p>
            </section>
            <section className="card">
              <h2>Jobs</h2>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Job</th>
                      <th>Every</th>
                      <th>Runs</th>
                      <th>Failures</th>
                      <th>Skipped</th>
                      <th>Last run</th>
                      <th>Last outcome</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {j.jobs.map((job) => (
                      <tr key={job.name}>
                        <td>
                          {humanize(job.name)}
                          <div className="cc-meta">{job.description}</div>
                        </td>
                        <td>{Math.round(job.interval_seconds / 60)} min</td>
                        <td>{job.runs}</td>
                        <td>{job.failures}</td>
                        <td>{job.skipped}</td>
                        <td>{formatRelative(job.last_finished_at)}</td>
                        <td>
                          {job.running ? (
                            <Pill tone="blue">Running</Pill>
                          ) : job.last_outcome === "success" ? (
                            <Pill tone="green">Success{job.last_result ? ` (${job.last_result})` : ""}</Pill>
                          ) : job.last_outcome === "failed" ? (
                            <Pill tone="red">Failed · {job.last_error_type}</Pill>
                          ) : job.last_outcome === "skipped" ? (
                            <Pill tone="grey">Skipped (switched off)</Pill>
                          ) : (
                            <Pill tone="grey">Not run yet</Pill>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={run.isPending}
                            onClick={() => run.mutate(job.name)}
                          >
                            {run.isPending && run.variables === job.name ? "Running…" : "Run now"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </QueryState>
    </div>
  );
}

// --- Email -------------------------------------------------------------------------------

export function EmailAdminPage() {
  const { accessToken } = useAuth();
  const { organization } = useSelectedOrganization();
  const [days, setDays] = useState(7);
  const [onlySelected, setOnlySelected] = useState(false);
  const params = { days, organization_id: onlySelected ? organization?.id : undefined };
  const email = useQuery({
    queryKey: ["control-center", "email", params],
    queryFn: () => controlCenterApi.email(accessToken as string, params),
    enabled: accessToken !== null,
  });
  const e = email.data;
  return (
    <div className="stack-lg">
      <PageHeader
        title="Email Administration"
        description="Providers in use and delivery outcomes. Keys, passwords and SMTP credentials are never shown."
        actions={
          <div className="cc-filters">
            <select aria-label="Period" value={days} onChange={(ev) => setDays(Number(ev.target.value))}>
              <option value={1}>Last 24 hours</option>
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
            <label className="cc-check">
              <input type="checkbox" checked={onlySelected} disabled={!organization} onChange={(ev) => setOnlySelected(ev.target.checked)} />
              {organization ? `Only ${organization.name}` : "Selected organization"}
            </label>
          </div>
        }
      />
      <QueryState isPending={email.isPending} error={email.error} label="email status">
        {e && (
          <>
            <div className="cc-metrics">
              <MetricCard label="Sent" value={e.sent} icon="send" tone="success" />
              <MetricCard label="Failed" value={e.failed} icon="x" tone={e.failed ? "danger" : "neutral"} />
              <MetricCard label="Delivery uncertain" value={e.uncertain} icon="clock" tone={e.uncertain ? "warn" : "neutral"} />
            </div>
            <div className="cc-grid-2">
              <section className="card">
                <h2>Primary — {e.provider.primary_provider}</h2>
                <KeyValue
                  items={[
                    ["Configured", yesNo(e.provider.primary_configured)],
                    ["Missing settings", e.provider.primary_missing.join(", ") || "—"],
                    ["Mode", humanize(e.provider.active_mode)],
                    ["Sender", e.provider.sender_address ?? "—"],
                  ]}
                />
              </section>
              <section className="card">
                <h2>Fallback — {e.provider.fallback_provider}</h2>
                <KeyValue
                  items={[
                    ["Configured", yesNo(e.provider.fallback_configured)],
                    ["Missing settings", e.provider.fallback_missing.join(", ") || "—"],
                    ["Problem", e.provider.fallback_problem ?? "—"],
                    ["Fallback switch", e.provider.fallback_enabled ? <Pill tone="green" key="f">On</Pill> : <Pill tone="red" key="f">Off</Pill>],
                  ]}
                />
              </section>
            </div>
            <section className="card">
              <h2>Recent failures</h2>
              <p className="cc-meta">{e.queue}</p>
              {e.recent_failures.length === 0 ? (
                <p className="muted">No failed or uncertain deliveries in this period.</p>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Kind</th>
                      <th>Organization</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.recent_failures.map((f, i) => (
                      <tr key={i}>
                        <td>{formatDateTime(f.occurred_at)}</td>
                        <td>{humanize(f.action)}</td>
                        <td>{f.organization_slug ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </>
        )}
      </QueryState>
    </div>
  );
}
