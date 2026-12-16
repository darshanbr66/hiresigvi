import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { ActionsMenu } from "../../../shared/components/ActionsMenu";
import { Alert } from "../../../shared/components/Alert";
import { Modal } from "../../../shared/components/Modal";
import { EmptyState } from "../../../shared/components/EmptyState";
import { Pagination } from "../../../shared/components/Pagination";
import { SkeletonTable } from "../../../shared/components/Skeleton";
import { statusTone, toneBadgeClass } from "../../../shared/lib/statusTone";
import { Spinner } from "../../../shared/components/Spinner";
import { useToast } from "../../../shared/components/ToastContext";
import type { ApplicationResponse } from "../../../types/recruitment";
import { useAuth } from "../../auth/AuthContext";
import { listCampusDrives } from "../campusDrives/api";
import { listCandidates } from "../candidates/api";
import { listInstitutions } from "../institutions/api";
import { listJobs } from "../jobs/api";
import {
  PAGE_SIZE,
  hasActiveCriteria,
  toApiQuery,
  useApplicationListState,
} from "./applicationFilters";
import { ApplicationListControls, type FilterField } from "./ApplicationListControls";
import { formatAppliedAt, submissionLocationDisplay, systemSummary } from "./applicationDisplay";
import { IpGeolocationAttribution } from "./IpGeolocationAttribution";
import { createApplication, deleteApplication, listApplicationsPage } from "./api";
import { ResumeExportModal, type ResumeExportSource } from "./ResumeExportModal";
import {
  DATE_PRESET_LABELS,
  MAX_SELECTED_IDS,
  NO_SELECTION,
  browserTimeZone,
  currentFiltersSelection,
  dateRangeSelection,
  isRowSelected,
  presetRange,
  rowSelectionToExport,
  selectedCount,
  setPageRows,
  toggleRow,
  type DatePreset,
  type RowSelection,
} from "./resumeExport";

/** Roles that may bulk-download resumes (`application.resume.export`); the
 * server enforces it, this only hides what would be refused. */
const EXPORT_ROLES = ["ORG_ADMIN", "RECRUITER"];

/** Header checkbox for "select every row on this page", with the mixed state
 * when only some are. `indeterminate` is a DOM property, not an attribute. */
function PageSelectCheckbox({
  checked,
  indeterminate,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label="Select all applications on this page"
      checked={checked}
      onChange={onChange}
    />
  );
}

const APPLICATIONS_QUERY_KEY = ["recruiter", "applications"];

const FILTER_FIELDS: FilterField[] = [
  "job",
  "status",
  "candidateType",
  "experience",
  "currentTitle",
  "currentCompany",
  "location",
  "preferredLocation",
  "qualification",
  "notice",
  "immediateJoiner",
  "applied",
  "source",
  "campusDrive",
  "institution",
];

export function ApplicationsPage() {
  const { accessToken, user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const token = accessToken as string;
  const { showToast } = useToast();
  const [showForm, setShowForm] = useState(false);
  // Search, filters, sort and page live in the URL and are applied by the server.
  const [listState, setListState] = useApplicationListState();
  const apiQuery = toApiQuery(listState);

  const applicationsQuery = useQuery({
    queryKey: [...APPLICATIONS_QUERY_KEY, "list", apiQuery],
    // The page number rides along with the rows, so the row numbers and the
    // "Showing 26–50" summary always describe the rows on screen.
    queryFn: async () => ({
      ...(await listApplicationsPage(apiQuery, token)),
      page: listState.page,
    }),
    enabled: accessToken !== null,
    // Keep showing the previous page (dimmed) while the next one loads.
    placeholderData: keepPreviousData,
  });

  const candidatesQuery = useQuery({
    queryKey: ["recruiter", "candidates"],
    queryFn: () => listCandidates(token),
    enabled: accessToken !== null,
  });

  const jobsQuery = useQuery({
    queryKey: ["recruiter", "jobs"],
    queryFn: () => listJobs(token),
    enabled: accessToken !== null,
  });

  // Options for the campus drive / institution filters. Same cache keys as
  // the Campus Drives and Institutions pages, so they share one fetch.
  const campusDrivesQuery = useQuery({
    queryKey: ["recruiter", "campus-drives"],
    queryFn: () => listCampusDrives(token),
    enabled: accessToken !== null,
  });

  const institutionsQuery = useQuery({
    queryKey: ["recruiter", "institutions", "active"],
    queryFn: () => listInstitutions(token, { activeOnly: true }),
    enabled: accessToken !== null,
  });

  const [candidateId, setCandidateId] = useState("");
  const [jobId, setJobId] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ApplicationResponse | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const createApplicationMutation = useMutation({
    mutationFn: () => createApplication({ candidate_id: candidateId, job_id: jobId }, token),
    onSuccess: () => {
      showToast("Application created.", "success");
      setCandidateId("");
      setJobId("");
      setFormError(null);
      setShowForm(false);
      void queryClient.invalidateQueries({ queryKey: APPLICATIONS_QUERY_KEY });
    },
    onError: (err) => {
      setFormError(err instanceof ApiError ? err.message : "Unable to reach the server.");
    },
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    createApplicationMutation.mutate();
  }

  function closeForm() {
    if (createApplicationMutation.isPending) return;
    setShowForm(false);
  }

  const deleteMutation = useMutation({
    mutationFn: () => deleteApplication(pendingDelete!.id, { reason: deleteReason.trim() }, token),
    onSuccess: (result) => {
      const name = pendingDelete?.candidate_full_name;
      showToast(
        result.candidate_deleted
          ? `Application deleted. It was ${name}'s only application, so their candidate profile was deleted too.`
          : `Application for ${name} was deleted.`,
        "success",
      );
      setPendingDelete(null);
      setDeleteReason("");
      setDeleteError(null);
      void queryClient.invalidateQueries({ queryKey: APPLICATIONS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "candidates"] });
    },
    onError: (err) => {
      setDeleteError(err instanceof ApiError ? err.message : "Unable to reach the server.");
    },
  });

  function openDeleteModal(application: ApplicationResponse) {
    setPendingDelete(application);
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

  const canManageApplications = !(
    applicationsQuery.error instanceof ApiError && applicationsQuery.error.status === 403
  );

  const applications = applicationsQuery.data?.items ?? [];
  const totalMatches = applicationsQuery.data?.total ?? 0;
  const shownPage = applicationsQuery.data?.page ?? listState.page;
  const criteriaActive = hasActiveCriteria(listState.filters);
  const lastPage = Math.max(1, Math.ceil(totalMatches / PAGE_SIZE));

  // --- bulk resume download ---------------------------------------------------
  const canExport =
    canManageApplications && (user?.roles.some((role) => EXPORT_ROLES.includes(role)) ?? false);
  const [rowSelection, setRowSelection] = useState<RowSelection>(NO_SELECTION);
  const [exportSource, setExportSource] = useState<ResumeExportSource | null>(null);
  const [clearOnDownload, setClearOnDownload] = useState(false);
  // A selection belongs to the filters it was made under: changing them
  // (search included) starts over. Paging and sorting keep it.
  const filtersKey = JSON.stringify(listState.filters);
  const selectedFor = useRef(filtersKey);
  useEffect(() => {
    if (selectedFor.current !== filtersKey) {
      selectedFor.current = filtersKey;
      setRowSelection(NO_SELECTION);
    }
  }, [filtersKey]);

  const pageIds = applications.map((application) => application.id);
  const pageAllSelected = pageIds.length > 0 && pageIds.every((id) => isRowSelected(rowSelection, id));
  const pageSomeSelected = pageIds.some((id) => isRowSelected(rowSelection, id));
  const selectionCount = selectedCount(rowSelection, totalMatches);
  const tooManyIds = rowSelection.kind === "ids" && rowSelection.ids.size > MAX_SELECTED_IDS;

  function exportSelected() {
    const selection = rowSelectionToExport(rowSelection, listState.filters);
    if (!selection) return;
    setClearOnDownload(true);
    setExportSource({
      kind: "fixed",
      title: "Download selected resumes",
      description:
        rowSelection.kind === "all"
          ? `All ${selectionCount} applications matching the current filters${
              rowSelection.excluded.size > 0 ? `, except ${rowSelection.excluded.size} you unticked` : ""
            }.`
          : `The ${selectionCount} application${selectionCount === 1 ? "" : "s"} you selected.`,
      selection,
    });
  }

  function exportPreset(preset: DatePreset) {
    const range = presetRange(preset);
    const label = DATE_PRESET_LABELS[preset];
    const days = range.from === range.to ? range.from : `${range.from} to ${range.to}`;
    setClearOnDownload(false);
    setExportSource({
      kind: "fixed",
      title: `Download resumes — ${label}`,
      description: `Applications received ${label.toLowerCase()} (${days}, in your timezone, ${browserTimeZone()})${
        criteriaActive ? ", with the list's other filters" : ""
      }.`,
      selection: dateRangeSelection(listState.filters, range),
    });
  }

  function exportAllMatching() {
    setClearOnDownload(false);
    setExportSource({
      kind: "fixed",
      title: "Download resumes — all matching",
      description: criteriaActive
        ? `Every application matching the current filters (${totalMatches}).`
        : `Every application (${totalMatches}).`,
      selection: currentFiltersSelection(listState.filters),
    });
  }

  // If the current page no longer exists (rows were deleted, or a stale link),
  // move to the last real page rather than showing an empty one.
  useEffect(() => {
    if (
      applicationsQuery.isSuccess &&
      !applicationsQuery.isPlaceholderData &&
      listState.page > lastPage
    ) {
      setListState({ ...listState, page: lastPage });
    }
  }, [applicationsQuery.isSuccess, applicationsQuery.isPlaceholderData, listState, lastPage, setListState]);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>Applications</h1>
          <p className="muted">Every candidate's progress through your hiring pipeline.</p>
        </div>
        {canManageApplications && (
          <div className="btn-group">
            {canExport && applicationsQuery.isSuccess && (totalMatches > 0 || criteriaActive) && (
              <ActionsMenu
                label="Download resumes"
                buttonIcon={null}
                buttonLabel="Download resumes"
                buttonClassName="btn btn-ghost"
                items={[
                  {
                    label: tooManyIds
                      ? `Selected applications (over ${MAX_SELECTED_IDS})`
                      : `Selected applications (${selectionCount})`,
                    icon: "check",
                    disabled: selectionCount === 0 || tooManyIds,
                    onSelect: exportSelected,
                  },
                  ...(Object.keys(DATE_PRESET_LABELS) as DatePreset[]).map((preset, index) => ({
                    label: DATE_PRESET_LABELS[preset],
                    icon: "calendar" as const,
                    separated: index === 0,
                    onSelect: () => exportPreset(preset),
                  })),
                  {
                    label: "Custom range…",
                    icon: "calendar",
                    onSelect: () => {
                      setClearOnDownload(false);
                      setExportSource({ kind: "custom", filters: listState.filters });
                    },
                  },
                  {
                    label: "All matching current filters",
                    icon: "download",
                    separated: true,
                    onSelect: exportAllMatching,
                  },
                ]}
              />
            )}
            <button type="button" className="btn btn-primary" onClick={() => setShowForm(true)}>
              + Link candidate to job
            </button>
          </div>
        )}
      </div>

      {applicationsQuery.isPending && <SkeletonTable columns={8} />}

      {applicationsQuery.isError && !canManageApplications && (
        <Alert>You do not have permission to view applications.</Alert>
      )}
      {applicationsQuery.isError && canManageApplications && (
        <Alert>
          {applicationsQuery.error instanceof ApiError
            ? applicationsQuery.error.message
            : "Could not load applications."}
        </Alert>
      )}

      {/* Nothing to search until at least one application exists. */}
      {((applicationsQuery.isSuccess && (totalMatches > 0 || criteriaActive)) ||
        (applicationsQuery.isError && canManageApplications)) && (
        <ApplicationListControls
          state={listState}
          onChange={setListState}
          fields={FILTER_FIELDS}
          jobs={jobsQuery.data}
          campusDrives={campusDrivesQuery.data}
          institutions={institutionsQuery.data}
          showSort
          searchLabel="Search applications"
          searchPlaceholder="Search by name, email, phone or job…"
        />
      )}

      {applicationsQuery.isSuccess && (
        <section className="stack-lg" style={{ gap: "1rem" }}>
          {totalMatches === 0 && !criteriaActive ? (
            <EmptyState icon="inbox" title="No applications yet">
              Use "+ Link candidate to job" above to add one, or wait for candidates to apply.
            </EmptyState>
          ) : totalMatches === 0 ? (
            <EmptyState icon="search" title="No applications match these filters">
              Try a different search, or remove some filters.
            </EmptyState>
          ) : (
            <>
            {canExport && (selectionCount > 0 || pageAllSelected) && (
              <div className="selection-bar" role="status" aria-label="Selection">
                <span>
                  {rowSelection.kind === "all"
                    ? `All ${selectionCount} matching applications are selected.`
                    : `${selectionCount} selected.`}
                </span>
                {rowSelection.kind === "ids" && pageAllSelected && totalMatches > pageIds.length && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setRowSelection({ kind: "all", excluded: new Set() })}
                  >
                    Select all {totalMatches} matching applications
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={exportSelected}
                  disabled={selectionCount === 0 || tooManyIds}
                >
                  Download selected resumes
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setRowSelection(NO_SELECTION)}
                >
                  Clear selection
                </button>
              </div>
            )}
            <div
              className={
                applicationsQuery.isPlaceholderData ? "table-scroll is-refreshing" : "table-scroll"
              }
              aria-busy={applicationsQuery.isPlaceholderData}
            >
              <table className="data-table applications-table">
                <thead>
                  <tr>
                    {canExport && (
                      <th className="cell-check">
                        <PageSelectCheckbox
                          checked={pageAllSelected}
                          indeterminate={pageSomeSelected && !pageAllSelected}
                          onChange={() =>
                            setRowSelection(setPageRows(rowSelection, pageIds, !pageAllSelected))
                          }
                        />
                      </th>
                    )}
                    <th>#</th>
                    <th>Candidate</th>
                    <th>Job</th>
                    <th>Status</th>
                    <th>Source</th>
                    <th>Applied</th>
                    <th>Submitted from</th>
                    <th>Resume</th>
                    {canManageApplications && (
                      <th className="cell-actions">
                        <span className="th-label-hidden">Actions</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {applications.map((application, index) => (
                    <tr
                      key={application.id}
                      className="clickable-row"
                      onClick={() => navigate(`/recruiter/applications/${application.id}`)}
                    >
                      {canExport && (
                        <td className="cell-check" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${application.candidate_full_name}’s application to ${application.job_title}`}
                            checked={isRowSelected(rowSelection, application.id)}
                            onChange={() => setRowSelection(toggleRow(rowSelection, application.id))}
                          />
                        </td>
                      )}
                      <td>{(shownPage - 1) * PAGE_SIZE + index + 1}</td>
                      <td>
                        {application.candidate_full_name}
                        <span className="cell-sub">
                          {[application.candidate_email, application.candidate_phone]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </td>
                      <td>{application.job_title}</td>
                      <td>
                        <span className={toneBadgeClass(statusTone(application.status))}>
                          {application.status}
                        </span>
                      </td>
                      <td>
                        <span className="badge badge-inactive">{application.source}</span>
                      </td>
                      <AppliedCells application={application} />
                      <td>{application.resume_id ? "Yes" : "—"}</td>
                      {canManageApplications && (
                        <td className="cell-actions" onClick={(e) => e.stopPropagation()}>
                          <ActionsMenu
                            label={`Actions for ${application.candidate_full_name}’s application to ${application.job_title}`}
                            items={[
                              {
                                label: "Delete",
                                icon: "trash",
                                danger: true,
                                onSelect: () => openDeleteModal(application),
                              },
                            ]}
                          />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}

          {totalMatches > 0 && (
            <Pagination
              page={shownPage}
              pageSize={PAGE_SIZE}
              total={totalMatches}
              noun={totalMatches === 1 ? "application" : "applications"}
              disabled={applicationsQuery.isPlaceholderData}
              onPageChange={(page) => setListState({ ...listState, page })}
            />
          )}
          {applications.some((a) => a.submission_location_status === "RESOLVED") && <IpGeolocationAttribution />}
        </section>
      )}

      {canManageApplications && showForm && (
        <Modal title="Link a candidate to a job" onClose={closeForm}>
          <p className="muted">
            Most applications arrive through your career site automatically — use this to add one
            by hand.
          </p>
          <form onSubmit={handleSubmit} noValidate>
            <label className="field">
              <span>Candidate</span>
              <select
                required
                value={candidateId}
                onChange={(e) => setCandidateId(e.target.value)}
                disabled={createApplicationMutation.isPending}
              >
                <option value="" disabled>
                  Select a candidate…
                </option>
                {candidatesQuery.data?.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.full_name} ({candidate.email})
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Job</span>
              <select
                required
                value={jobId}
                onChange={(e) => setJobId(e.target.value)}
                disabled={createApplicationMutation.isPending}
              >
                <option value="" disabled>
                  Select a job…
                </option>
                {jobsQuery.data?.map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.title}
                  </option>
                ))}
              </select>
            </label>

            {(candidatesQuery.data?.length ?? 0) === 0 && (
              <p className="field-hint">Add a candidate first from the Candidates page.</p>
            )}
            {(jobsQuery.data?.length ?? 0) === 0 && (
              <p className="field-hint">Create a job first from the Jobs page.</p>
            )}

            {formError && <Alert>{formError}</Alert>}

            <div className="btn-group" style={{ marginTop: "1rem" }}>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={createApplicationMutation.isPending || !candidateId || !jobId}
              >
                {createApplicationMutation.isPending ? (
                  <Spinner label="Linking…" />
                ) : (
                  "Create application"
                )}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={closeForm}
                disabled={createApplicationMutation.isPending}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {exportSource && (
        <ResumeExportModal
          source={exportSource}
          token={token}
          onClose={() => setExportSource(null)}
          onDownloaded={() => {
            if (clearOnDownload) setRowSelection(NO_SELECTION);
          }}
        />
      )}

      {pendingDelete && (
        <Modal title="Delete application" onClose={closeDeleteModal}>
          <form onSubmit={handleDeleteSubmit}>
            <p>
              <strong>Candidate:</strong> {pendingDelete.candidate_full_name}
              <br />
              <strong>Job:</strong> {pendingDelete.job_title}
            </p>
            <p className="muted">
              This permanently deletes this application and everything recorded for it: status
              history, AI screening, assessment attempts, interviews, notes and its documents. If it
              is {pendingDelete.candidate_full_name}&apos;s only application, their candidate profile
              and uploaded documents are permanently deleted too. This can&apos;t be undone; the
              deletion is recorded in Activities.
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
                placeholder="e.g. Duplicate application"
              />
            </label>

            {deleteError && <Alert>{deleteError}</Alert>}

            <div className="btn-group" style={{ marginTop: "1rem" }}>
              <button type="submit" className="btn btn-danger" disabled={deleteMutation.isPending}>
                {deleteMutation.isPending ? <Spinner label="Deleting…" /> : "Delete application"}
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

/** The applied date with weekday and time (viewer's timezone) beneath, and
 * where and from what device it was submitted: the approximate place, with
 * "OS · browser · device" beneath (applicationDisplay.ts). Each line only
 * when known; the cell is empty when neither is. */
function AppliedCells({ application }: { application: ApplicationResponse }) {
  const applied = formatAppliedAt(application.applied_at);
  const location = submissionLocationDisplay(application);
  const system = systemSummary(application.submission_system_info);
  return (
    <>
      <td className="cell-applied">
        <time dateTime={application.applied_at}>
          {applied.date}
          <span className="cell-sub">
            {applied.weekday} · {applied.time}
          </span>
        </time>
      </td>
      <td className="cell-applied-from" title={location?.explanation}>
        {location?.text}
        {system && <span className="cell-sub">{system}</span>}
      </td>
    </>
  );
}
