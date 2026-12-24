import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pagination } from "../../../shared/components/Pagination";
import { useToast } from "../../../shared/components/ToastContext";
import type { AdminOrganization } from "../../../types/controlCenter";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";
import { EventHistory, IdentitySearch, lifecycleKey, LifecycleTotalsCards, PAGE_SIZE } from "./lifecycleParts";
import { OrganizationSelector, RequireOrganization } from "./SelectedOrganization";
import { formatDateTime, humanize, PageHeader, Pill, QueryState } from "./ui";
import { describeErrorWithWait } from "../../../lib/describeError";

type Tab = "records" | "applications" | "deletions" | "permissions" | "failures" | "cleanup" | "legacy";

const TABS: [Tab, string][] = [
  ["records", "Records"],
  ["applications", "Application history"],
  ["deletions", "Deletion history"],
  ["permissions", "Permission history"],
  ["failures", "Failed operations"],
  ["cleanup", "File cleanup"],
  ["legacy", "Legacy records"],
];

/** Candidate lifecycle: what survives a permanent deletion — counters and an
 * append-only, pseudonymous history per person. Deleted profiles are never
 * shown as if they still existed: records carry a reference, not a name. */
export function LifecyclePage() {
  const [tab, setTab] = useState<Tab>("records");
  return (
    <div className="stack-lg">
      <PageHeader
        title="Candidate Lifecycle"
        description="Applications, deletions, reapplications and reapply permissions per person — kept without personal data after a candidate is deleted."
      />
      <OrganizationSelector />
      <RequireOrganization>
        {(organization) => (
          <>
            <Totals organization={organization} />
            <div className="cc-tabs" role="tablist" aria-label="Lifecycle views">
              {TABS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  className={`cc-tab${tab === id ? " cc-tab-active" : ""}`}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            {tab === "records" && <IdentitySearch organization={organization} />}
            {tab === "applications" && (
              <EventHistory
                organization={organization}
                title="Application history"
                eventTypes={["APPLICATION_SUBMITTED", "REAPPLICATION_SUBMITTED", "LIFECYCLE_BACKFILLED"]}
              />
            )}
            {tab === "deletions" && (
              <EventHistory
                organization={organization}
                title="Deletion history"
                eventTypes={["CANDIDATE_DELETED", "DELETION_FAILED"]}
              />
            )}
            {tab === "permissions" && (
              <EventHistory
                organization={organization}
                title="Reapply permission history"
                eventTypes={["REAPPLY_PERMISSION_GRANTED", "REAPPLY_PERMISSION_REVOKED", "REAPPLY_BLOCKED"]}
              />
            )}
            {tab === "failures" && (
              <EventHistory
                organization={organization}
                title="Failed operations"
                eventTypes={["DELETION_FAILED", "FILE_CLEANUP_FAILED", "FILE_CLEANUP_RETRIED"]}
                outcome="FAILURE"
              />
            )}
            {tab === "cleanup" && <CleanupTasks organization={organization} />}
            {tab === "legacy" && <LegacyRecords organization={organization} />}
          </>
        )}
      </RequireOrganization>
    </div>
  );
}

function Totals({ organization }: { organization: AdminOrganization }) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const totals = useQuery({
    queryKey: lifecycleKey(organization.id, "totals"),
    queryFn: () => controlCenterApi.lifecycleTotals(accessToken as string, organization.id),
    enabled: accessToken !== null,
  });
  const backfill = useMutation({
    mutationFn: () => controlCenterApi.backfill(accessToken as string, organization.id),
    onSuccess: (result) => {
      showToast(
        result.created ? `Created ${result.created} lifecycle record(s) from existing candidates.` : "Every candidate already has a lifecycle record.",
        "success",
      );
      void queryClient.invalidateQueries({ queryKey: lifecycleKey(organization.id) });
    },
    onError: (error) => showToast(describeErrorWithWait(error, "Backfill failed."), "error"),
  });
  return (
    <section className="stack-sm">
      <QueryState isPending={totals.isPending} error={totals.error} label="lifecycle totals">
        {totals.data && <LifecycleTotalsCards totals={totals.data} />}
      </QueryState>
      <p className="cc-meta">
        Candidates who applied before lifecycle tracking began get their record when first needed.{" "}
        <button type="button" className="link-button" disabled={backfill.isPending} onClick={() => backfill.mutate()}>
          {backfill.isPending ? "Creating…" : "Create missing records now"}
        </button>
      </p>
    </section>
  );
}

function CleanupTasks({ organization }: { organization: AdminOrganization }) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [status, setStatus] = useState<"PENDING" | "RESOLVED" | "">("PENDING");
  const [page, setPage] = useState(1);
  const params = { status: status || undefined, offset: (page - 1) * PAGE_SIZE, limit: PAGE_SIZE };
  const tasks = useQuery({
    queryKey: lifecycleKey(organization.id, "cleanup", params),
    queryFn: () => controlCenterApi.cleanupTasks(accessToken as string, organization.id, params),
    enabled: accessToken !== null,
  });
  const retry = useMutation({
    mutationFn: (taskId: string) => controlCenterApi.retryCleanup(accessToken as string, organization.id, taskId),
    onSuccess: (result) => {
      showToast(
        result.outcome
          ? `Cleanup resolved: ${humanize(result.outcome)}.`
          : `Retry failed again (${result.error_type ?? "unknown error"}).`,
        result.outcome ? "success" : "error",
      );
      void queryClient.invalidateQueries({ queryKey: lifecycleKey(organization.id) });
    },
    onError: (error) => showToast(describeErrorWithWait(error, "Retry failed."), "error"),
  });
  return (
    <section className="card">
      <div className="cc-section-head">
        <h2>Failed file cleanups</h2>
        <select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1); }}>
          <option value="PENDING">Pending</option>
          <option value="RESOLVED">Resolved</option>
          <option value="">All</option>
        </select>
      </div>
      <p className="muted">
        Stored files a deletion could not remove. A retry removes a file only if no remaining record references it.
      </p>
      <QueryState isPending={tasks.isPending} error={tasks.error} label="cleanup tasks">
        {tasks.data && tasks.data.items.length === 0 ? (
          <p className="muted">Nothing here.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Created</th>
                  <th>File</th>
                  <th>Storage</th>
                  <th>Attempts</th>
                  <th>Last error</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tasks.data?.items.map((task) => (
                  <tr key={task.id}>
                    <td>{formatDateTime(task.created_at)}</td>
                    <td>{humanize(task.file_kind)}</td>
                    <td>
                      {task.storage_provider}
                      <div className="cc-meta">
                        <code>{task.storage_path}</code>
                      </div>
                    </td>
                    <td>{task.attempts}</td>
                    <td>{task.last_error_type ?? "—"}</td>
                    <td>
                      {task.status === "PENDING" ? (
                        <Pill tone="orange">Pending</Pill>
                      ) : (
                        <Pill tone="green">{humanize(task.outcome ?? "resolved")}</Pill>
                      )}
                    </td>
                    <td>
                      {task.status === "PENDING" && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={retry.isPending}
                          onClick={() => retry.mutate(task.id)}
                        >
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tasks.data && (
          <Pagination page={page} pageSize={PAGE_SIZE} total={tasks.data.total} onPageChange={setPage} noun="tasks" />
        )}
      </QueryState>
    </section>
  );
}

function LegacyRecords({ organization }: { organization: AdminOrganization }) {
  const { accessToken } = useAuth();
  const legacy = useQuery({
    queryKey: lifecycleKey(organization.id, "legacy"),
    queryFn: () => controlCenterApi.legacyRecords(accessToken as string, organization.id),
    enabled: accessToken !== null,
  });
  return (
    <section className="card">
      <h2>Legacy soft-deleted records</h2>
      <QueryState isPending={legacy.isPending} error={legacy.error} label="legacy records">
        {legacy.data && (
          <>
            <p className="muted">{legacy.data.note}</p>
            {legacy.data.items.length === 0 ? (
              <p className="muted">None in this organization.</p>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Kind</th>
                      <th>Candidate id</th>
                      <th>Applications</th>
                      <th>Related rows</th>
                      <th>Files (shared)</th>
                      <th>Blocked</th>
                    </tr>
                  </thead>
                  <tbody>
                    {legacy.data.items.map((item) => (
                      <tr key={`${item.kind}-${item.candidate_id}`}>
                        <td>{humanize(item.kind)}</td>
                        <td>
                          <code>{item.candidate_id}</code>
                        </td>
                        <td>
                          {item.application_count} ({item.archived_application_count} archived)
                        </td>
                        <td className="cc-meta">
                          {Object.entries(item.related_counts)
                            .filter(([, n]) => n > 0)
                            .map(([k, n]) => `${humanize(k)}: ${n}`)
                            .join(" · ") || "—"}
                        </td>
                        <td>
                          {item.file_count} ({item.shared_file_count})
                        </td>
                        <td>{item.blocked_by_program_records ? <Pill tone="orange">Program records</Pill> : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </QueryState>
    </section>
  );
}
