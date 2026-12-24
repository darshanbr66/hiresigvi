import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { ActionsMenu } from "../../../shared/components/ActionsMenu";
import { Alert } from "../../../shared/components/Alert";
import { EmptyState } from "../../../shared/components/EmptyState";
import { PendingPlaceholder } from "../../../shared/components/PendingPlaceholder";
import { SkeletonTable } from "../../../shared/components/Skeleton";
import { useConfirmedDelete } from "../../../shared/hooks/useConfirmedDelete";
import { SCHOLARSHIP_STATUS_LABELS, type ScholarshipStatus } from "../../../types/scholarship";
import { useAuth } from "../../auth/AuthContext";
import { deleteScholarship, listScholarships } from "../api";
import { MANAGE_ROLES, SCHOLARSHIP_STATUS_BADGE, awardLine, formatDate } from "../format";

const STATUS_FILTERS: ScholarshipStatus[] = ["DRAFT", "PUBLISHED", "CLOSED", "ARCHIVED"];

/** The scholarships HR publishes on the organization's scholarship page —
 * independent of recruitment programs. */
export function ScholarshipsPage() {
  const { accessToken, user } = useAuth();
  const token = accessToken as string;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canManage = user?.roles.some((r) => MANAGE_ROLES.includes(r)) ?? false;
  const [status, setStatus] = useState<ScholarshipStatus | "">("");

  const listQuery = useQuery({
    queryKey: ["recruiter", "scholarships", status],
    queryFn: () => listScholarships(token, status || undefined),
    enabled: accessToken !== null,
  });
  const deletion = useConfirmedDelete({
    noun: "scholarship",
    remove: (id) => deleteScholarship(id, token),
    onDeleted: () => void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarships"] }),
  });
  const forbidden = listQuery.error instanceof ApiError && listQuery.error.status === 403;

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>Scholarships</h1>
          <p className="muted">
            Published scholarships appear on your organization's scholarship page, where candidates
            apply with a verified email and a PDF resume.
          </p>
        </div>
        {canManage && !forbidden && (
          <button type="button" className="btn btn-primary" onClick={() => navigate("/recruiter/scholarships/new")}>
            + New scholarship
          </button>
        )}
      </div>

      {!forbidden && (
        <div className="filter-bar" role="search" aria-label="Filter scholarships">
          <label className="field" style={{ maxWidth: "16rem" }}>
            <span>Status</span>
            <select
              className="filter-select"
              value={status}
              onChange={(e) => setStatus(e.target.value as ScholarshipStatus | "")}
            >
              <option value="">All</option>
              {STATUS_FILTERS.map((s) => (
                <option key={s} value={s}>
                  {SCHOLARSHIP_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {deletion.error && <Alert>{deletion.error}</Alert>}
      {listQuery.isPending && (
        <PendingPlaceholder what="scholarships">
          <SkeletonTable columns={6} />
        </PendingPlaceholder>
      )}
      {forbidden && <Alert>You do not have permission to view scholarships.</Alert>}
      {listQuery.isError && !forbidden && <Alert>Could not load scholarships.</Alert>}
      {listQuery.isSuccess &&
        (listQuery.data.length === 0 ? (
          <EmptyState icon="program" title={status ? "No scholarships with this status" : "No scholarships yet"}>
            {canManage && !status
              ? "Create a scholarship as a draft; candidates see nothing until you publish it."
              : null}
          </EmptyState>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Scholarship</th>
                  <th>Status</th>
                  <th>Award</th>
                  <th>Opens</th>
                  <th>Closes</th>
                  <th>Applications</th>
                  {canManage && (
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {listQuery.data.map((s) => (
                  <tr
                    key={s.id}
                    className="clickable-row"
                    onClick={() => navigate(`/recruiter/scholarships/${s.id}`)}
                  >
                    <td>
                      <Link to={`/recruiter/scholarships/${s.id}`} onClick={(e) => e.stopPropagation()}>
                        {s.title}
                      </Link>
                      {s.status === "PUBLISHED" && (
                        <span className="cell-sub">
                          {s.accepting_applications ? "Accepting applications" : "Not accepting applications now"}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={`badge ${SCHOLARSHIP_STATUS_BADGE[s.status]}`}>
                        {SCHOLARSHIP_STATUS_LABELS[s.status]}
                      </span>
                    </td>
                    <td>{awardLine(s) ?? "Not set"}</td>
                    <td>{s.opens_at ? formatDate(s.opens_at) : <span className="muted">On publishing</span>}</td>
                    <td>{s.closes_at ? formatDate(s.closes_at) : <span className="muted">No closing date</span>}</td>
                    <td>{s.application_count}</td>
                    {canManage && (
                      <td className="cell-actions">
                        <ActionsMenu
                          label={`Actions for "${s.title}"`}
                          items={[{ label: "Delete", danger: true, onSelect: () => deletion.requestDelete(s) }]}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      {deletion.dialog}
    </div>
  );
}
