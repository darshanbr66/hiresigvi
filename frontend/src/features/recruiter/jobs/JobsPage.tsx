import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { describeError, fieldErrorsFrom, otherIssuesMessage } from "../../../lib/describeError";
import { ActionsMenu, type ActionsMenuItem } from "../../../shared/components/ActionsMenu";
import { Alert } from "../../../shared/components/Alert";
import { ConfirmDialog } from "../../../shared/components/ConfirmDialog";
import type { IconName } from "../../../shared/components/Icon";
import { Modal } from "../../../shared/components/Modal";
import { EmptyState } from "../../../shared/components/EmptyState";
import { FieldError } from "../../../shared/components/FieldError";
import { FormErrorSummary, type FormIssue } from "../../../shared/components/FormErrorSummary";
import { Pagination } from "../../../shared/components/Pagination";
import { SkeletonTable } from "../../../shared/components/Skeleton";
import { Spinner } from "../../../shared/components/Spinner";
import { useToast } from "../../../shared/components/ToastContext";
import { useClientPagination } from "../../../shared/hooks/useClientPagination";
import { useFormErrorFocus } from "../../../shared/hooks/useFormErrorFocus";
import { fieldAria } from "../../../shared/lib/fieldAria";
import {
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYMENT_TYPES,
  type EmploymentType,
  type JobResponse,
  type JobStatus,
} from "../../../types/recruitment";
import { useAuth } from "../../auth/AuthContext";
import { createJob, deleteJob, listJobs, updateJob } from "./api";
import {
  detailsFromJob,
  detailsPayload,
  EMPTY_DETAILS,
  EmploymentDetailsFields,
  type EmploymentDetailsForm,
} from "./employmentDetails";

const JOBS_QUERY_KEY = ["recruiter", "jobs"];

/** The job form's own fields, by the server's field name — where a
 * validation error from the API is shown inline. Issues for anything else
 * (the employment details) stay in the form-level message. */
const JOB_FORM_FIELDS = {
  title: "title",
  department: "department",
  location: "location",
  openings_count: "openingsCount",
  description: "description",
} as const;
type JobFormField = (typeof JOB_FORM_FIELDS)[keyof typeof JOB_FORM_FIELDS];
/** In form order, with the visible labels the error summary uses. */
const JOB_FORM_LABELS: [JobFormField, string][] = [
  ["title", "Title"],
  ["department", "Department"],
  ["location", "Location"],
  ["openingsCount", "Number of openings"],
  ["description", "Job Description"],
];

const STATUS_BADGE_CLASS: Record<JobStatus, string> = {
  DRAFT: "badge-inactive",
  OPEN: "badge-active",
  ON_HOLD: "badge-warn",
  CLOSED: "badge-inactive",
  WITHDRAWN: "badge-inactive",
};

/** Status shown in the badge (the enum value stays the data). */
const STATUS_LABEL: Record<JobStatus, string> = {
  DRAFT: "Draft",
  OPEN: "Open",
  ON_HOLD: "On hold",
  CLOSED: "Closed",
  WITHDRAWN: "Withdrawn",
};

interface JobStatusAction {
  label: string;
  status: JobStatus;
  icon: IconName;
  confirm?: boolean;
}

function jobActions(job: JobResponse): JobStatusAction[] {
  switch (job.status) {
    case "DRAFT":
      return [{ label: "Publish", status: "OPEN", icon: "send" }];
    case "OPEN":
      return [
        { label: "Put on hold", status: "ON_HOLD", icon: "pause" },
        { label: "Close", status: "CLOSED", icon: "x", confirm: true },
      ];
    case "ON_HOLD":
      return [
        { label: "Reopen", status: "OPEN", icon: "refresh" },
        { label: "Close", status: "CLOSED", icon: "x", confirm: true },
      ];
    case "CLOSED":
      return [{ label: "Reopen", status: "OPEN", icon: "refresh" }];
    default:
      return [];
  }
}

interface JobFormState {
  title: string;
  department: string;
  location: string;
  /** null only for a recruitment program's carrier job, which has no type. */
  employmentType: EmploymentType | null;
  details: EmploymentDetailsForm;
  openingsCount: string;
  description: string;
  descriptionVisible: boolean;
}

const EMPTY_FORM: JobFormState = {
  title: "",
  department: "",
  location: "",
  employmentType: "FULL_TIME",
  details: EMPTY_DETAILS,
  openingsCount: "1",
  description: "",
  descriptionVisible: true,
};

function jobToFormState(job: JobResponse): JobFormState {
  return {
    title: job.title,
    department: job.department ?? "",
    location: job.location ?? "",
    employmentType: job.employment_type,
    details: detailsFromJob(job),
    openingsCount: String(job.openings_count),
    description: job.description,
    descriptionVisible: job.description_visible,
  };
}

/** No icon library exists in this project (see ThemeToggle's plain-emoji
 * convention) — small inline SVGs, matching that lightweight approach. */
function EyeIcon({ visible }: { visible: boolean }) {
  if (visible) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M1.5 12S5 5 12 5s10.5 7 10.5 7-3.5 7-10.5 7S1.5 12 1.5 12Z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3 3l18 18M10.6 10.7a3 3 0 0 0 4.2 4.2M6.6 6.7C3.9 8.4 1.5 12 1.5 12S5 19 12 19c1.8 0 3.4-.4 4.7-1M17.4 17.3C20.1 15.6 22.5 12 22.5 12S19.4 6.2 14 5.2"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function JobsPage() {
  const { accessToken } = useAuth();
  const token = accessToken as string;
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const jobsQuery = useQuery({
    queryKey: JOBS_QUERY_KEY,
    queryFn: () => listJobs(token),
    enabled: accessToken !== null,
  });

  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingJob, setEditingJob] = useState<JobResponse | null>(null);
  const [form, setForm] = useState<JobFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [openingsError, setOpeningsError] = useState<string | null>(null);
  const [serverFieldErrors, setServerFieldErrors] = useState<Partial<Record<JobFormField, string>>>({});
  const { summaryRef, focusProblems } = useFormErrorFocus();
  const fieldIds: Record<JobFormField, string> = {
    title: useId(),
    department: useId(),
    location: useId(),
    openingsCount: useId(),
    description: useId(),
  };
  const fieldErrors: Partial<Record<JobFormField, string>> = {
    ...serverFieldErrors,
    ...(openingsError ? { openingsCount: openingsError } : {}),
  };
  const formIssues: FormIssue[] = JOB_FORM_LABELS.filter(([key]) => fieldErrors[key]).map(([key, label]) => ({
    fieldId: fieldIds[key],
    label,
    message: fieldErrors[key] as string,
  }));
  /** Updates one field and drops the server's complaint about it. */
  function setField<K extends keyof JobFormState>(key: K, value: JobFormState[K], field?: JobFormField) {
    setForm((current) => ({ ...current, [key]: value }));
    if (field && serverFieldErrors[field]) {
      setServerFieldErrors(({ [field]: _dropped, ...rest }) => rest);
    }
  }
  const [pendingClose, setPendingClose] = useState<JobResponse | null>(null);
  // The job whose status just changed: its row flashes and its badge pops once.
  const [flashJobId, setFlashJobId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<JobResponse | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  function openCreateForm() {
    setEditingJob(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setOpeningsError(null);
    setServerFieldErrors({});
    setShowForm(true);
  }

  function openEditForm(job: JobResponse) {
    setEditingJob(job);
    setForm(jobToFormState(job));
    setFormError(null);
    setOpeningsError(null);
    setServerFieldErrors({});
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditingJob(null);
  }

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        title: form.title,
        department: form.department || null,
        location: form.location || null,
        ...(form.employmentType
          ? { employment_type: form.employmentType, ...detailsPayload(form.employmentType, form.details) }
          : {}),
        description: form.description,
        description_visible: form.descriptionVisible,
        openings_count: Number(form.openingsCount),
      };
      return editingJob
        ? updateJob(editingJob.id, payload, token)
        : createJob(payload, token);
    },
    onSuccess: () => {
      showToast(editingJob ? "Job updated." : "Job created.", "success");
      closeForm();
      void queryClient.invalidateQueries({ queryKey: JOBS_QUERY_KEY });
    },
    onError: (err) => {
      const { fieldErrors: placed, others } = fieldErrorsFrom(err, JOB_FORM_FIELDS);
      const invalid = JOB_FORM_LABELS.map(([key]) => key).filter((key) => placed[key]);
      if (invalid.length === 0) {
        setServerFieldErrors({});
        setFormError(describeError(err, editingJob ? "Could not save the job." : "Could not create the job."));
        return;
      }
      // Each problem under its own field; only what no field shows stays
      // in the form-level message, so nothing is said twice.
      setServerFieldErrors(placed);
      setFormError(otherIssuesMessage(others));
      focusProblems(invalid.map((key) => fieldIds[key]));
    },
  });

  const statusMutation = useMutation({
    mutationFn: ({ jobId, status }: { jobId: string; status: JobStatus; label: string }) =>
      updateJob(jobId, { status }, token),
    onSuccess: (_data, variables) => {
      const title = jobsQuery.data?.find((job) => job.id === variables.jobId)?.title;
      const now = { OPEN: "open", ON_HOLD: "on hold", CLOSED: "closed", DRAFT: "a draft" }[variables.status as string];
      showToast(
        title && now ? `“${title}” is now ${now}.` : `${variables.label} — done.`,
        "success",
      );
      setFlashJobId(variables.jobId);
      window.setTimeout(() => setFlashJobId((current) => (current === variables.jobId ? null : current)), 1800);
      setPendingClose(null);
      void queryClient.invalidateQueries({ queryKey: JOBS_QUERY_KEY });
    },
  });

  function validateOpenings(value: string): boolean {
    const num = Number(value);
    if (!Number.isInteger(num) || num < 1) {
      setOpeningsError("Number of openings must be a positive whole number.");
      return false;
    }
    setOpeningsError(null);
    return true;
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!validateOpenings(form.openingsCount)) {
      focusProblems([fieldIds.openingsCount]);
      return;
    }
    setFormError(null);
    saveMutation.mutate();
  }

  function handleAction(job: JobResponse, action: JobStatusAction) {
    if (action.confirm) {
      setPendingClose(job);
    } else {
      statusMutation.mutate({ jobId: job.id, status: action.status, label: action.label });
    }
  }

  const deleteMutation = useMutation({
    mutationFn: () => deleteJob(pendingDelete!.id, { reason: deleteReason.trim() }, token),
    onSuccess: () => {
      showToast(`${pendingDelete?.title} was deleted.`, "success");
      setPendingDelete(null);
      setDeleteReason("");
      setDeleteError(null);
      void queryClient.invalidateQueries({ queryKey: JOBS_QUERY_KEY });
    },
    onError: (err) => {
      setDeleteError(describeError(err));
    },
  });

  function openDeleteModal(job: JobResponse) {
    setPendingDelete(job);
    setDeleteReason("");
    setDeleteError(null);
  }

  function closeDeleteModal() {
    if (deleteMutation.isPending) return;
    setPendingDelete(null);
    setDeleteReason("");
    setDeleteError(null);
  }

  function handleDeleteSubmit(event: FormEvent) {
    event.preventDefault();
    if (deleteReason.trim().length === 0) {
      setDeleteError("A reason for deletion is required.");
      return;
    }
    deleteMutation.mutate();
  }

  const canManageJobs = !(jobsQuery.error instanceof ApiError && jobsQuery.error.status === 403);

  const [typeFilter, setTypeFilter] = useState<EmploymentType | "">("");

  const filteredJobs = useMemo(() => {
    if (!jobsQuery.data) return [];
    const term = search.trim().toLowerCase();
    return jobsQuery.data.filter(
      (job) =>
        (!typeFilter || job.employment_type === typeFilter) &&
        (!term ||
          job.title.toLowerCase().includes(term) ||
          (job.department ?? "").toLowerCase().includes(term) ||
          (job.location ?? "").toLowerCase().includes(term)),
    );
  }, [jobsQuery.data, search, typeFilter]);

  // Search and the type filter run over every job; only the result is paged.
  const pagination = useClientPagination(filteredJobs);

  function rowActions(job: JobResponse): ActionsMenuItem[] {
    return [
      { label: "AI Match", icon: "sparkles", onSelect: () => navigate(`/recruiter/ai?jobId=${job.id}`) },
      { label: "Edit", icon: "edit", onSelect: () => openEditForm(job) },
      ...jobActions(job).map((action) => ({
        label: action.label,
        icon: action.icon,
        disabled: statusMutation.isPending,
        onSelect: () => handleAction(job, action),
      })),
      { label: "Delete", icon: "trash", danger: true, separated: true, onSelect: () => openDeleteModal(job) },
    ];
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>Jobs</h1>
          <p className="muted">Open requisitions across your organization.</p>
        </div>
        {canManageJobs && (
          <div className="page-header-actions">
            <button type="button" className="btn btn-primary" onClick={openCreateForm}>
              + New job
            </button>
          </div>
        )}
      </div>

      {jobsQuery.isPending && <SkeletonTable columns={8} />}

      {jobsQuery.isError && !canManageJobs && (
        <Alert>You do not have permission to view jobs.</Alert>
      )}
      {jobsQuery.isError && canManageJobs && (
        <Alert>
          {describeError(jobsQuery.error, "Could not load jobs.")}
        </Alert>
      )}

      {jobsQuery.isSuccess && (
        <section className="stack-lg" style={{ gap: "1rem" }}>
          {jobsQuery.data.length === 0 ? (
            <EmptyState
              icon="jobs"
              title="No jobs yet"
              action={
                canManageJobs ? (
                  <button type="button" className="btn btn-primary" onClick={openCreateForm}>
                    Create your first job
                  </button>
                ) : undefined
              }
            >
              Create your first requisition to start hiring.
            </EmptyState>
          ) : (
            <>
              <div className="toolbar toolbar-split">
                <input
                  className="search-input"
                  placeholder="Search by title, department, or location…"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    pagination.setPage(1);
                  }}
                />
                <select
                  aria-label="Employment type"
                  value={typeFilter}
                  onChange={(e) => {
                    setTypeFilter(e.target.value as EmploymentType | "");
                    pagination.setPage(1);
                  }}
                >
                  <option value="">All types</option>
                  {EMPLOYMENT_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {EMPLOYMENT_TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
              </div>
              {filteredJobs.length === 0 ? (
                <EmptyState icon="search" title="No jobs match these filters">
                  Try a different search, or choose another type.
                </EmptyState>
              ) : (
                <>
                  <div className="table-scroll">
                    <table className="data-table jobs-table">
                      <thead>
                        <tr>
                          <th className="cell-num">#</th>
                          <th>Title</th>
                          <th className="col-department">Department</th>
                          <th>Location</th>
                          <th>Type</th>
                          <th className="cell-num">Openings</th>
                          <th>Status</th>
                          {canManageJobs && (
                            <th className="cell-actions">
                              <span className="th-label-hidden">Actions</span>
                            </th>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {pagination.pageItems.map((job, index) => (
                          <tr key={job.id} className={flashJobId === job.id ? "row-flash" : undefined}>
                            <td className="cell-num cell-index">{pagination.offset + index + 1}</td>
                            <td className="cell-title">
                              <span className="cell-clamp" title={job.title}>
                                {job.title}
                              </span>
                              {/* Shown under the title only when the Department column is hidden (narrow screens). */}
                              {job.department && <span className="cell-sub cell-sub-narrow">{job.department}</span>}
                            </td>
                            <td className="col-department">{job.department ?? "—"}</td>
                            <td className="cell-location">
                              <span className="cell-clamp" title={job.location ?? undefined}>
                                {job.location ?? "—"}
                              </span>
                            </td>
                            <td className="cell-nowrap">
                              {job.employment_type ? EMPLOYMENT_TYPE_LABELS[job.employment_type] : "Program"}
                            </td>
                            <td className="cell-num">{job.openings_count}</td>
                            <td className="cell-nowrap">
                              <span
                                key={job.status}
                                className={`badge ${STATUS_BADGE_CLASS[job.status]}${flashJobId === job.id ? " badge-pop" : ""}`}
                              >
                                {STATUS_LABEL[job.status]}
                              </span>
                            </td>
                            {canManageJobs && (
                              <td className="cell-actions">
                                <ActionsMenu
                                  label={`Actions for “${job.title}”`}
                                  buttonIcon="more-vertical"
                                  items={rowActions(job)}
                                />
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pagination
                    page={pagination.page}
                    pageSize={pagination.pageSize}
                    total={pagination.total}
                    noun={pagination.total === 1 ? "job" : "jobs"}
                    onPageChange={pagination.setPage}
                    showPageNumbers
                  />
                </>
              )}
            </>
          )}
        </section>
      )}

      {canManageJobs && showForm && (
        <Modal title={editingJob ? `Edit ${editingJob.title}` : "Create a job"} onClose={closeForm}>
          <form onSubmit={handleSubmit}>
            <FormErrorSummary ref={summaryRef} issues={formIssues} />
            <label className="field">
              <span id={`${fieldIds.title}-label`}>Title</span>
              <input
                aria-labelledby={`${fieldIds.title}-label`}
                {...fieldAria(fieldIds.title, fieldErrors.title)}
                required
                value={form.title}
                onChange={(e) => setField("title", e.target.value, "title")}
                disabled={saveMutation.isPending}
              />
              <FieldError fieldId={fieldIds.title} message={fieldErrors.title} />
            </label>

            <div className="field-row">
              <label className="field">
                <span id={`${fieldIds.department}-label`}>Department</span>
                <input
                  aria-labelledby={`${fieldIds.department}-label`}
                {...fieldAria(fieldIds.department, fieldErrors.department)}
                  value={form.department}
                  onChange={(e) => setField("department", e.target.value, "department")}
                  disabled={saveMutation.isPending}
                />
                <FieldError fieldId={fieldIds.department} message={fieldErrors.department} />
              </label>

              <label className="field">
                <span id={`${fieldIds.location}-label`}>Location</span>
                <input
                  aria-labelledby={`${fieldIds.location}-label`}
                {...fieldAria(fieldIds.location, fieldErrors.location)}
                  value={form.location}
                  onChange={(e) => setField("location", e.target.value, "location")}
                  disabled={saveMutation.isPending}
                />
                <FieldError fieldId={fieldIds.location} message={fieldErrors.location} />
              </label>
            </div>

            <div className="field-row">
              <label className="field">
                <span>Employment type</span>
                {form.employmentType ? (
                  <select
                    required
                    value={form.employmentType}
                    onChange={(e) => setForm({ ...form, employmentType: e.target.value as EmploymentType })}
                    disabled={saveMutation.isPending}
                  >
                    {EMPLOYMENT_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {EMPLOYMENT_TYPE_LABELS[type]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="field-hint">Recruitment program job — managed from Programs.</span>
                )}
              </label>

              <label className="field">
                <span id={`${fieldIds.openingsCount}-label`}>Number of openings</span>
                <input
                  aria-labelledby={`${fieldIds.openingsCount}-label`}
                  {...fieldAria(
                    fieldIds.openingsCount,
                    fieldErrors.openingsCount,
                    fieldErrors.openingsCount ? undefined : "hint",
                  )}
                  type="number"
                  min={1}
                  step={1}
                  required
                  value={form.openingsCount}
                  onChange={(e) => {
                    setField("openingsCount", e.target.value, "openingsCount");
                    if (openingsError) validateOpenings(e.target.value);
                  }}
                  onBlur={(e) => validateOpenings(e.target.value)}
                  disabled={saveMutation.isPending}
                />
                {fieldErrors.openingsCount ? (
                  <FieldError fieldId={fieldIds.openingsCount} message={fieldErrors.openingsCount} />
                ) : (
                  <span id={`${fieldIds.openingsCount}-hint`} className="field-hint">
                    How many positions are you hiring for this role?
                  </span>
                )}
              </label>
            </div>

            {form.employmentType && (
              <EmploymentDetailsFields
                type={form.employmentType}
                value={form.details}
                onChange={(details) => setForm({ ...form, details })}
                disabled={saveMutation.isPending}
              />
            )}

            <label className="field">
              <span style={{ display: "flex", alignItems: "center", gap: "0.5rem", justifyContent: "space-between" }}>
                <span id={`${fieldIds.description}-label`}>Job Description</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}
                  onClick={() => setForm({ ...form, descriptionVisible: !form.descriptionVisible })}
                  disabled={saveMutation.isPending}
                  aria-pressed={form.descriptionVisible}
                  title={
                    form.descriptionVisible
                      ? "Visible to candidates on the public job page — click to hide"
                      : "Hidden from candidates on the public job page — click to show"
                  }
                >
                  <EyeIcon visible={form.descriptionVisible} />
                  {form.descriptionVisible ? "Visible to candidates" : "Hidden from candidates"}
                </button>
              </span>
              <textarea
                aria-labelledby={`${fieldIds.description}-label`}
                {...fieldAria(fieldIds.description, fieldErrors.description)}
                required
                rows={4}
                value={form.description}
                onChange={(e) => setField("description", e.target.value, "description")}
                disabled={saveMutation.isPending}
              />
              <FieldError fieldId={fieldIds.description} message={fieldErrors.description} />
              {!form.descriptionVisible && (
                <span className="field-hint">
                  This description is saved but hidden from the public job page. Toggle "Visible to
                  candidates" to show it again.
                </span>
              )}
            </label>

            {formError && <Alert>{formError}</Alert>}

            <div className="btn-group" style={{ marginTop: "1rem" }}>
              <button type="submit" className="btn btn-primary" disabled={saveMutation.isPending}>
                {saveMutation.isPending ? (
                  <Spinner label={editingJob ? "Saving…" : "Creating…"} />
                ) : editingJob ? (
                  "Save changes"
                ) : (
                  "Create job"
                )}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={closeForm}
                disabled={saveMutation.isPending}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {pendingClose && (
        <ConfirmDialog
          title="Close this job?"
          message={`This closes "${pendingClose.title}". It stays in your job history and any existing applications are unaffected — you can reopen it at any time.`}
          confirmLabel="Close job"
          isConfirming={statusMutation.isPending}
          onCancel={() => setPendingClose(null)}
          onConfirm={() =>
            statusMutation.mutate({ jobId: pendingClose.id, status: "CLOSED", label: "Close" })
          }
        />
      )}

      {pendingDelete && (
        <Modal title="Delete job" onClose={closeDeleteModal}>
          <form onSubmit={handleDeleteSubmit}>
            <p>
              <strong>Job:</strong> {pendingDelete.title}
            </p>
            <p className="muted">
              This removes "{pendingDelete.title}" from your active job list. Any applications
              against it are preserved, and this action is recorded in Activities.
            </p>
            <label className="field">
              <span>Reason for deletion</span>
              <textarea
                required
                rows={3}
                value={deleteReason}
                onChange={(e) => {
                  setDeleteReason(e.target.value);
                  if (deleteError) setDeleteError(null);
                }}
                disabled={deleteMutation.isPending}
                placeholder="e.g. Requisition cancelled"
              />
            </label>

            {deleteError && <Alert>{deleteError}</Alert>}

            <div className="btn-group" style={{ marginTop: "1rem" }}>
              <button type="submit" className="btn btn-danger" disabled={deleteMutation.isPending}>
                {deleteMutation.isPending ? <Spinner label="Deleting…" /> : "Delete job"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={closeDeleteModal}
                disabled={deleteMutation.isPending}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
