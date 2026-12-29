import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { describeError } from "../../../lib/describeError";
import { ActionsMenu } from "../../../shared/components/ActionsMenu";
import { Alert } from "../../../shared/components/Alert";
import { BackLink } from "../../../shared/components/BackLink";
import { ConfirmDialog } from "../../../shared/components/ConfirmDialog";
import { EmptyState } from "../../../shared/components/EmptyState";
import { SkeletonTable } from "../../../shared/components/Skeleton";
import { useToast } from "../../../shared/components/ToastContext";
import { useConfirmedDelete } from "../../../shared/hooks/useConfirmedDelete";
import {
  APPLICATION_STATUS_LABELS,
  AWARD_FREQUENCY_LABELS,
  EDUCATION_LEVEL_LABELS,
  SCHOLARSHIP_STATUS_LABELS,
  type ScholarshipApplicationStatus,
  type ScholarshipResponse,
  type ScholarshipStatus,
} from "../../../types/scholarship";
import { useAuth } from "../../auth/AuthContext";
import {
  changeScholarshipStatus,
  deleteScholarship,
  getScholarship,
  listScholarshipApplications,
} from "../api";
import {
  APPLICATION_STATUS_BADGE,
  MANAGE_ROLES,
  SCHOLARSHIP_STATUS_BADGE,
  SCHOLARSHIP_TRANSITIONS,
  applicationWindow,
  awardLine,
  formatDateTime,
} from "../format";
import { useApplicationDelete } from "./useApplicationDelete";

const APPLICATION_FILTERS = Object.keys(APPLICATION_STATUS_LABELS) as ScholarshipApplicationStatus[];

/** What each move is called on the page, and what HR is told first. */
const ACTIONS: Record<
  ScholarshipStatus,
  { label: (from: ScholarshipStatus) => string; confirm: string; danger?: boolean; primary?: boolean }
> = {
  PUBLISHED: {
    label: (from) => (from === "CLOSED" ? "Reopen" : "Publish"),
    confirm:
      "It appears on your organization's scholarship page, and candidates can apply between its opening and closing dates.",
    primary: true,
  },
  CLOSED: {
    label: () => "Close",
    confirm:
      "Candidates can no longer apply. It stays on the scholarship page marked Closed, and existing applications are kept.",
  },
  ARCHIVED: {
    label: () => "Archive",
    confirm:
      "It is removed from the scholarship page and can no longer be edited or reopened. Applications stay available for review.",
    danger: true,
  },
  DRAFT: { label: () => "", confirm: "" },
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="detail-row">
      <span className="detail-row-label">{label}</span>
      <div>{children}</div>
    </div>
  );
}

function ScholarshipFacts({ s }: { s: ScholarshipResponse }) {
  return (
    <section className="card stack-sm">
      <h2>Details</h2>
      <Row label="Description">
        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{s.description}</p>
      </Row>
      <Row label="Award">
        {awardLine(s) ?? "Not set"}
        {s.award_frequency && <span className="cell-sub">{AWARD_FREQUENCY_LABELS[s.award_frequency]}</span>}
      </Row>
      <Row label="Eligibility">
        {s.eligible_education_levels.length
          ? s.eligible_education_levels.map((l) => EDUCATION_LEVEL_LABELS[l]).join(", ")
          : "Not set"}
        <span className="cell-sub">
          {s.eligible_study_years.length
            ? `Year ${s.eligible_study_years.join(", ")} of study`
            : "Any year of study"}
        </span>
      </Row>
      <Row label="Applications">
        {applicationWindow(s.opens_at, s.closes_at)}
        {s.status === "PUBLISHED" && (
          <span className="cell-sub">
            {s.accepting_applications ? "Accepting applications now" : "Not accepting applications now"}
          </span>
        )}
      </Row>
      <Row label="Terms">
        {s.terms ? <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{s.terms}</p> : "Not set"}
        <span className="cell-sub">Version {s.terms_version}</span>
      </Row>
      <Row label="History">
        Created {formatDateTime(s.created_at)}
        {s.published_at && <span className="cell-sub">First published {formatDateTime(s.published_at)}</span>}
      </Row>
    </section>
  );
}

export function ScholarshipDetailPage() {
  const { scholarshipId = "" } = useParams<{ scholarshipId: string }>();
  const { accessToken, user } = useAuth();
  const token = accessToken as string;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const canManage = user?.roles.some((r) => MANAGE_ROLES.includes(r)) ?? false;
  const [pending, setPending] = useState<ScholarshipStatus | null>(null);
  const [actionError, setActionError] = useState<{ message: string; problems: string[] } | null>(null);
  const [appFilter, setAppFilter] = useState<ScholarshipApplicationStatus | "">("");
  const [showDeleted, setShowDeleted] = useState(false);

  const query = useQuery({
    queryKey: ["recruiter", "scholarship", scholarshipId],
    queryFn: () => getScholarship(scholarshipId, token),
    enabled: accessToken !== null,
  });
  const applications = useQuery({
    queryKey: ["recruiter", "scholarship", scholarshipId, "applications", appFilter, showDeleted],
    queryFn: () => listScholarshipApplications(scholarshipId, token, appFilter || undefined, showDeleted),
    enabled: accessToken !== null && query.isSuccess,
  });

  const deletion = useConfirmedDelete({
    noun: "scholarship",
    remove: (id) => deleteScholarship(id, token),
    onDeleted: () => {
      navigate("/recruiter/scholarships");
      queryClient.removeQueries({ queryKey: ["recruiter", "scholarship", scholarshipId] });
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarships"] });
    },
  });

  const applicationDeletion = useApplicationDelete({
    scholarshipId,
    token,
    roles: user?.roles ?? [],
    onDeleted: () => {
      // The applicant list and this scholarship's count, then the counts on the list page.
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarship", scholarshipId] });
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarships"] });
    },
  });
  const deleteLabel = applicationDeletion.label;

  const statusMutation = useMutation({
    mutationFn: (status: ScholarshipStatus) => changeScholarshipStatus(scholarshipId, status, token),
    onSuccess: (saved) => {
      queryClient.setQueryData(["recruiter", "scholarship", scholarshipId], saved);
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarships"] });
      showToast(`Scholarship ${SCHOLARSHIP_STATUS_LABELS[saved.status].toLowerCase()}.`, "success");
      setPending(null);
    },
    onError: (err) => {
      const problems = err instanceof ApiError && Array.isArray(err.data?.problems) ? err.data.problems.map(String) : [];
      setActionError({ message: describeError(err), problems });
      setPending(null);
    },
  });

  if (query.isPending) return <SkeletonTable columns={2} />;
  if (query.isError) {
    return (
      <div className="stack-lg">
        <p>
          <BackLink to="/recruiter/scholarships">Back to scholarships</BackLink>
        </p>
        <Alert>{describeError(query.error, "Could not load the scholarship.")}</Alert>
      </div>
    );
  }

  const s = query.data;
  const moves = canManage ? SCHOLARSHIP_TRANSITIONS[s.status] : [];

  return (
    <div className="stack-lg">
      <p>
        <BackLink to="/recruiter/scholarships">Back to scholarships</BackLink>
      </p>
      <div className="page-header">
        <div>
          <h1>{s.title}</h1>
          <span className={`badge ${SCHOLARSHIP_STATUS_BADGE[s.status]}`}>{SCHOLARSHIP_STATUS_LABELS[s.status]}</span>
        </div>
        {canManage && (
          <div className="btn-group">
            {s.status !== "ARCHIVED" && (
              <button type="button" className="btn btn-ghost" onClick={() => navigate(`/recruiter/scholarships/${s.id}/edit`)}>
                Edit
              </button>
            )}
            {moves.map((to) => (
              <button
                key={to}
                type="button"
                className={`btn ${ACTIONS[to].primary ? "btn-primary" : ACTIONS[to].danger ? "btn-danger" : "btn-ghost"}`}
                onClick={() => {
                  setActionError(null);
                  setPending(to);
                }}
                disabled={statusMutation.isPending || (to === "PUBLISHED" && s.publication_problems.length > 0)}
              >
                {ACTIONS[to].label(s.status)}
              </button>
            ))}
            <ActionsMenu
              label="More scholarship actions"
              items={[{ label: "Delete", danger: true, onSelect: () => deletion.requestDelete(s) }]}
            />
          </div>
        )}
      </div>

      {s.status !== "PUBLISHED" && s.status !== "ARCHIVED" && s.publication_problems.length > 0 && (
        <Alert variant="warning">
          Complete these before publishing:
          <ul>
            {s.publication_problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
      )}
      {deletion.error && <Alert>{deletion.error}</Alert>}
      {actionError && (
        <Alert>
          {actionError.message}
          {actionError.problems.length > 0 && (
            <ul>
              {actionError.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      <ScholarshipFacts s={s} />

      <section className="card stack-sm">
        <div className="page-header">
          <h2>Applicants ({s.application_count})</h2>
          <div className="btn-group">
            {applicationDeletion.canPurge && (
              <label className="field" style={{ margin: 0 }}>
                <span className="sr-only">Show current or deleted applicants</span>
                <select
                  className="filter-select"
                  value={showDeleted ? "deleted" : "current"}
                  onChange={(e) => setShowDeleted(e.target.value === "deleted")}
                >
                  <option value="current">Current applicants</option>
                  <option value="deleted">Deleted applicants</option>
                </select>
              </label>
            )}
            <label className="field" style={{ margin: 0 }}>
              <span className="sr-only">Filter applicants by status</span>
              <select
                className="filter-select"
                value={appFilter}
                onChange={(e) => setAppFilter(e.target.value as ScholarshipApplicationStatus | "")}
              >
                <option value="">All statuses</option>
                {APPLICATION_FILTERS.map((st) => (
                  <option key={st} value={st}>
                    {APPLICATION_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        {applicationDeletion.error && <Alert>{applicationDeletion.error}</Alert>}
        {applications.isPending && <SkeletonTable columns={5} />}
        {applications.isError && <Alert>Could not load applicants.</Alert>}
        {applications.isSuccess &&
          (applications.data.length === 0 ? (
            <EmptyState
              icon="candidates"
              title={
                appFilter ? "No applicants with this status" : showDeleted ? "No deleted applicants" : "No applicants yet"
              }
              compact
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Applicant</th>
                    <th>Education</th>
                    <th>Institution</th>
                    <th>Status</th>
                    <th>Submitted</th>
                    {deleteLabel && (
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {applications.data.map((a) => {
                    const to = `/recruiter/scholarships/${s.id}/applications/${a.id}`;
                    return (
                      <tr key={a.id} className="clickable-row" onClick={() => navigate(to)}>
                        <td>
                          <Link to={to} onClick={(e) => e.stopPropagation()}>
                            {a.full_name}
                          </Link>
                          <span className="cell-sub">{a.email}</span>
                        </td>
                        <td>
                          {EDUCATION_LEVEL_LABELS[a.education_level]}
                          <span className="cell-sub">Year {a.study_year} · {a.specialization}</span>
                        </td>
                        <td>{a.institution_name}</td>
                        <td>
                          <span className={`badge ${APPLICATION_STATUS_BADGE[a.status]}`}>
                            {APPLICATION_STATUS_LABELS[a.status]}
                          </span>
                        </td>
                        <td>{formatDateTime(a.submitted_at)}</td>
                        {deleteLabel && (
                          <td className="cell-actions">
                            <ActionsMenu
                              label={`Actions for ${a.full_name}'s application`}
                              items={[
                                {
                                  label: deleteLabel,
                                  danger: true,
                                  onSelect: () => applicationDeletion.requestDelete(a),
                                },
                              ]}
                            />
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
      </section>

      {deletion.dialog}
      {applicationDeletion.dialog}
      {pending && (
        <ConfirmDialog
          title={`${ACTIONS[pending].label(s.status)} "${s.title}"?`}
          message={ACTIONS[pending].confirm}
          confirmLabel={ACTIONS[pending].label(s.status)}
          danger={ACTIONS[pending].danger}
          isConfirming={statusMutation.isPending}
          onConfirm={() => statusMutation.mutate(pending)}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}
