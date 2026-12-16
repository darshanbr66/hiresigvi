import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { ActionsMenu } from "../../../shared/components/ActionsMenu";
import { Alert } from "../../../shared/components/Alert";
import { Modal } from "../../../shared/components/Modal";
import { Avatar } from "../../../shared/components/Avatar";
import { EmptyState } from "../../../shared/components/EmptyState";
import { Pagination } from "../../../shared/components/Pagination";
import { SkeletonTable } from "../../../shared/components/Skeleton";
import { Spinner } from "../../../shared/components/Spinner";
import { useToast } from "../../../shared/components/ToastContext";
import { useDebouncedValue } from "../../../shared/hooks/useDebouncedValue";
import type { CandidateResponse, CandidateSource } from "../../../types/recruitment";
import { useAuth } from "../../auth/AuthContext";
import { listJobs } from "../jobs/api";
import {
  addApplicationWithResume,
  createCandidate,
  deleteCandidate,
  getCandidate,
  listCandidatesPage,
} from "./api";
import { ReapplyPermissionPanel } from "./ReapplyPermissionPanel";
import { canGrantReapply } from "./reapplyPermission";

/** Roles a recruiter-added candidate can be put forward for — the same set
 * the candidate detail page offers. */
const SELECTABLE_JOB_STATUSES = ["OPEN", "DRAFT", "ON_HOLD"];

const CANDIDATES_QUERY_KEY = ["recruiter", "candidates"];

const PAGE_SIZE = 10;
/** One request when typing pauses, as on the Applications list. */
const SEARCH_DEBOUNCE_MS = 300;

/** The page and search, kept in the URL (`?q=…&page=…`) so a reload, a
 * shared link or the back button returns to the same view. */
function useCandidateListState() {
  const [searchParams, setSearchParams] = useSearchParams();
  const q = (searchParams.get("q") ?? "").trim();
  const parsedPage = Number.parseInt(searchParams.get("page") ?? "", 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const state = useMemo(() => ({ q, page }), [q, page]);
  const setState = useCallback(
    (next: { q: string; page: number }) => {
      const params = new URLSearchParams();
      if (next.q) params.set("q", next.q);
      if (next.page > 1) params.set("page", String(next.page));
      setSearchParams(params);
    },
    [setSearchParams],
  );
  return [state, setState] as const;
}

/** Skills shown inline per row; the rest collapse into a "+N" badge whose
 * tooltip lists them (the detail page has the full profile). */
const VISIBLE_SKILLS = 3;

/** The resume-extracted skills as compact badges, or nothing at all when
 * none were extracted. */
function SkillBadges({ skills }: { skills: readonly string[] }) {
  if (skills.length === 0) return <span className="muted">—</span>;
  const shown = skills.slice(0, VISIBLE_SKILLS);
  const hidden = skills.slice(VISIBLE_SKILLS);
  return (
    <span className="skill-badges" title={skills.join(", ")}>
      {shown.map((skill) => (
        <span key={skill} className="badge badge-inactive skill-badge">
          {skill}
        </span>
      ))}
      {hidden.length > 0 && (
        <span
          className="badge badge-inactive skill-badge-more"
          aria-label={`${hidden.length} more skill${hidden.length === 1 ? "" : "s"}: ${hidden.join(", ")}`}
        >
          +{hidden.length}
        </span>
      )}
    </span>
  );
}

const SOURCE_BADGE: Record<CandidateSource, string> = {
  PORTAL: "badge-active",
  RECRUITER_ADDED: "badge-inactive",
  CAMPUS_IMPORT: "badge-warn",
  REFERRAL: "badge-inactive",
  OTHER: "badge-inactive",
};

export function CandidatesPage() {
  const { accessToken, user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [showForm, setShowForm] = useState(false);

  // Search and page live in the URL and are applied by the server, over
  // every candidate, not just the rows on screen.
  const [listState, setListState] = useCandidateListState();
  const candidatesQuery = useQuery({
    queryKey: [...CANDIDATES_QUERY_KEY, "page", listState],
    queryFn: () =>
      listCandidatesPage({ page: listState.page, pageSize: PAGE_SIZE, q: listState.q }, accessToken as string),
    enabled: accessToken !== null,
    // Keep showing the previous page (dimmed) while the next one loads.
    placeholderData: keepPreviousData,
  });

  const [search, setSearch] = useState(listState.q);
  const debouncedSearch = useDebouncedValue(search, SEARCH_DEBOUNCE_MS);
  // The search this page last pushed to (or read from) the URL: tells "the
  // user typed" apart from "the URL changed" (back button, a link).
  const sentSearch = useRef(listState.q);
  const latestListState = useRef(listState);
  useEffect(() => {
    latestListState.current = listState;
  });

  // Typing settled -> search from page 1.
  useEffect(() => {
    const term = debouncedSearch.trim();
    if (term === sentSearch.current) return;
    sentSearch.current = term;
    setListState({ ...latestListState.current, q: term, page: 1 });
  }, [debouncedSearch, setListState]);

  // Search changed in the URL -> show it in the box.
  useEffect(() => {
    if (listState.q !== sentSearch.current) {
      sentSearch.current = listState.q;
      setSearch(listState.q);
    }
  }, [listState.q]);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [location, setLocation] = useState("");
  const [currentTitle, setCurrentTitle] = useState("");
  const [yearsExperience, setYearsExperience] = useState("");
  // Optional in this form: HR often adds a candidate before deciding which
  // role to put them forward for. Supplied together, they create the
  // application and run AI screening in the same step.
  const [jobId, setJobId] = useState("");
  const [resume, setResume] = useState<File | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CandidateResponse | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const jobsQuery = useQuery({
    queryKey: ["recruiter", "jobs"],
    queryFn: () => listJobs(accessToken as string),
    enabled: accessToken !== null,
  });

  const selectableJobs = (jobsQuery.data ?? []).filter(
    (job) => SELECTABLE_JOB_STATUSES.includes(job.status) && !job.deleted_at,
  );

  /**
   * Create the candidate, then — when HR also chose a role and attached a
   * resume — create the application and run the existing AI screening on it.
   *
   * A candidate who already exists is never duplicated: the backend refuses
   * the create and names the profile it collided with, and we continue on
   * *that* candidate, so the resume and role land on the existing record
   * along with all their history.
   */
  const createCandidateMutation = useMutation({
    mutationFn: async () => {
      const token = accessToken as string;
      let candidate: CandidateResponse | null = null;
      let reusedExisting = false;
      try {
        candidate = await createCandidate(
          {
            email,
            full_name: fullName,
            phone: phone || null,
            location: location || null,
            current_title: currentTitle || null,
            years_experience: yearsExperience ? Number(yearsExperience) : null,
          },
          token,
        );
      } catch (err) {
        const existingId =
          err instanceof ApiError && typeof err.data?.existing_candidate_id === "string"
            ? err.data.existing_candidate_id
            : null;
        // Only worth continuing if there is something to add to that
        // profile; otherwise the collision *is* the answer HR needs.
        if (!existingId || !jobId || !resume) throw err;
        candidate = await getCandidate(existingId, token);
        reusedExisting = true;
      }

      if (!jobId || !resume) {
        return { candidate, reusedExisting, application: null };
      }
      const result = await addApplicationWithResume(
        candidate.id,
        { jobId, resume, runScreening: true },
        token,
      );
      return { candidate, reusedExisting, application: result };
    },
    onSuccess: ({ candidate, reusedExisting, application }) => {
      const screened =
        application?.screening?.recommendation ?? application?.screening?.decision ?? null;
      if (application) {
        const who = reusedExisting
          ? `${candidate.full_name} already existed — added to`
          : `${candidate.full_name} added to`;
        showToast(
          `${who} ${application.application.job_title}.${screened ? ` AI screening: ${screened}.` : ""}`,
          "success",
        );
      } else {
        showToast("Candidate added.", "success");
      }
      setFullName("");
      setEmail("");
      setPhone("");
      setLocation("");
      setCurrentTitle("");
      setYearsExperience("");
      setJobId("");
      setResume(null);
      setFormError(null);
      setShowForm(false);
      void queryClient.invalidateQueries({ queryKey: CANDIDATES_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "applications"] });
    },
    onError: (err) => {
      setFormError(err instanceof ApiError ? err.message : "Unable to reach the server.");
    },
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    // Both or neither: a role with no resume has nothing to screen, and a
    // resume with no role has nowhere to go.
    if (Boolean(jobId) !== Boolean(resume)) {
      setFormError(
        jobId
          ? "Attach the candidate's resume, or clear the applying role."
          : "Select the applying role, or remove the resume.",
      );
      return;
    }
    createCandidateMutation.mutate();
  }

  const deleteMutation = useMutation({
    mutationFn: () => deleteCandidate(pendingDelete!.id, deleteReason.trim(), accessToken as string),
    onSuccess: (result) => {
      const count = result.deleted_application_ids.length;
      showToast(
        `${pendingDelete?.full_name} and ${count} application${count === 1 ? "" : "s"} were permanently deleted.`,
        "success",
      );
      setPendingDelete(null);
      setDeleteReason("");
      setDeleteError(null);
      void queryClient.invalidateQueries({ queryKey: CANDIDATES_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "applications"] });
    },
    onError: (err) => {
      setDeleteError(err instanceof ApiError ? err.message : "Unable to reach the server.");
    },
  });

  function openDeleteModal(candidate: CandidateResponse) {
    setPendingDelete(candidate);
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

  const canManageCandidates = !(
    candidatesQuery.error instanceof ApiError && candidatesQuery.error.status === 403
  );

  const rows = candidatesQuery.data?.items ?? [];
  const total = candidatesQuery.data?.total ?? 0;
  const shownPage = candidatesQuery.data?.page ?? listState.page;
  const pageSize = candidatesQuery.data?.page_size ?? PAGE_SIZE;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  // If the current page no longer exists (candidates were deleted, or a
  // stale link), move to the last real page rather than showing an empty one.
  useEffect(() => {
    if (candidatesQuery.isSuccess && !candidatesQuery.isPlaceholderData && listState.page > lastPage) {
      setListState({ ...listState, page: lastPage });
    }
  }, [candidatesQuery.isSuccess, candidatesQuery.isPlaceholderData, listState, lastPage, setListState]);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1>Candidates</h1>
          <p className="muted">Everyone in your talent pipeline.</p>
        </div>
        {canManageCandidates && (
          <button type="button" className="btn btn-primary" onClick={() => setShowForm(true)}>
            + Add candidate
          </button>
        )}
      </div>

      {canGrantReapply(user?.roles) && <ReapplyPermissionPanel />}

      {candidatesQuery.isPending && <SkeletonTable columns={9} />}

      {candidatesQuery.isError && !canManageCandidates && (
        <Alert>You do not have permission to view candidates.</Alert>
      )}
      {candidatesQuery.isError && canManageCandidates && (
        <Alert>
          {candidatesQuery.error instanceof ApiError
            ? candidatesQuery.error.message
            : "Could not load candidates."}
        </Alert>
      )}

      {candidatesQuery.isSuccess && (
        <section className="stack-lg" style={{ gap: "1rem" }}>
          {total === 0 && !listState.q ? (
            <EmptyState icon="candidates" title="No candidates yet">
              They'll show up here automatically once your career site starts receiving applications.
            </EmptyState>
          ) : (
            <>
              <div className="toolbar toolbar-split">
                <input
                  className="search-input"
                  aria-label="Search candidates"
                  placeholder="Search by name, email, phone, title, company, location, or skill…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              {total === 0 ? (
                <p className="muted">No candidates match “{listState.q}”.</p>
              ) : (
              <div className="table-scroll">
                <table className="data-table candidates-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Name</th>
                      <th>Contact</th>
                      <th>Current role</th>
                      <th>Location</th>
                      <th>Experience</th>
                      <th className="col-skills">Key skills</th>
                      <th>Source</th>
                      {canManageCandidates && (
                        <th className="cell-actions">
                          <span className="th-label-hidden">Actions</span>
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((candidate, index) => (
                      <tr
                        key={candidate.id}
                        className="clickable-row"
                        onClick={() => navigate(`/recruiter/candidates/${candidate.id}`)}
                      >
                        <td>{(shownPage - 1) * pageSize + index + 1}</td>
                        <td>
                          <span className="person-cell">
                            <Avatar name={candidate.full_name} />
                            <span>{candidate.full_name}</span>
                          </span>
                        </td>
                        <td className="cell-contact">
                          <span className="cell-clamp" title={candidate.email}>
                            {candidate.email}
                          </span>
                          {candidate.phone && <span className="cell-sub">{candidate.phone}</span>}
                        </td>
                        <td className="cell-role">
                          {candidate.current_title || candidate.current_company ? (
                            <>
                              <span className="cell-clamp">
                                {candidate.current_title ?? candidate.current_company}
                              </span>
                              {candidate.current_title && candidate.current_company && (
                                <span className="cell-sub">{candidate.current_company}</span>
                              )}
                            </>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td className="cell-location">{candidate.location ?? "—"}</td>
                        <td className="cell-nowrap">
                          {candidate.years_experience !== null
                            ? `${candidate.years_experience} yrs`
                            : "—"}
                        </td>
                        <td className="col-skills">
                          <SkillBadges skills={candidate.skills} />
                        </td>
                        <td>
                          <span className={`badge ${SOURCE_BADGE[candidate.source]}`}>
                            {candidate.source}
                          </span>
                        </td>
                        {canManageCandidates && (
                          <td className="cell-actions" onClick={(e) => e.stopPropagation()}>
                            <ActionsMenu
                              label={`Actions for ${candidate.full_name}`}
                              items={[
                                {
                                  label: "Delete",
                                  icon: "trash",
                                  danger: true,
                                  onSelect: () => openDeleteModal(candidate),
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
              )}
              {total > 0 && (
                <Pagination
                  page={shownPage}
                  pageSize={pageSize}
                  total={total}
                  noun={total === 1 ? "candidate" : "candidates"}
                  disabled={candidatesQuery.isPlaceholderData}
                  onPageChange={(page) => setListState({ ...listState, page })}
                />
              )}
            </>
          )}
        </section>
      )}

      {canManageCandidates && showForm && (
        <Modal title="Add a candidate" onClose={() => setShowForm(false)}>
          <form onSubmit={handleSubmit}>
            <label className="field">
              <span>Full name</span>
              <input
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                disabled={createCandidateMutation.isPending}
              />
            </label>

            <label className="field">
              <span>Email</span>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={createCandidateMutation.isPending}
              />
            </label>

            <label className="field">
              <span>Phone</span>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                disabled={createCandidateMutation.isPending}
              />
            </label>

            <label className="field">
              <span>Location</span>
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                disabled={createCandidateMutation.isPending}
              />
            </label>

            <label className="field">
              <span>Current title</span>
              <input
                value={currentTitle}
                onChange={(e) => setCurrentTitle(e.target.value)}
                disabled={createCandidateMutation.isPending}
              />
            </label>

            <label className="field">
              <span>Years of experience</span>
              <input
                type="number"
                min={0}
                max={80}
                value={yearsExperience}
                onChange={(e) => setYearsExperience(e.target.value)}
                disabled={createCandidateMutation.isPending}
              />
            </label>

            <fieldset className="field" style={{ border: "none", padding: 0, margin: 0 }}>
              <legend style={{ padding: 0, marginBottom: "0.35rem" }}>
                Applying role <span className="muted">(optional)</span>
              </legend>
              <p className="muted" style={{ fontSize: "0.82rem", marginTop: 0 }}>
                Choose a role and attach the resume to create the application now and run AI
                screening against that role. AI screening is advisory — you stay the decision
                maker.
              </p>

              <label className="field">
                <span>Role</span>
                <select
                  value={jobId}
                  onChange={(e) => {
                    setJobId(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  disabled={createCandidateMutation.isPending || jobsQuery.isPending}
                >
                  <option value="">{jobsQuery.isPending ? "Loading roles…" : "No role yet"}</option>
                  {selectableJobs.map((job) => (
                    <option key={job.id} value={job.id}>
                      {job.title}
                      {job.department ? ` — ${job.department}` : ""}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>Add resume</span>
                <input
                  type="file"
                  accept=".pdf,.doc,.docx,.txt"
                  onChange={(e) => {
                    setResume(e.target.files?.[0] ?? null);
                    if (formError) setFormError(null);
                  }}
                  disabled={createCandidateMutation.isPending}
                />
              </label>
            </fieldset>

            {formError && <Alert>{formError}</Alert>}

            <div className="btn-group" style={{ marginTop: "1rem" }}>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={createCandidateMutation.isPending}
              >
                {createCandidateMutation.isPending ? <Spinner label="Adding…" /> : "Add candidate"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setShowForm(false)}
                disabled={createCandidateMutation.isPending}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {pendingDelete && (
        <Modal title="Delete candidate" onClose={closeDeleteModal}>
          <form onSubmit={handleDeleteSubmit}>
            <p>
              <strong>Candidate:</strong> {pendingDelete.full_name}
              <br />
              <strong>Email:</strong> {pendingDelete.email}
            </p>
            <p className="muted">
              This permanently deletes {pendingDelete.full_name}&apos;s profile, every application
              they have, and all related data: resumes and uploaded documents, AI screening
              results, assessment attempts, interviews and notes. This can&apos;t be undone; the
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
                placeholder="e.g. Duplicate candidate record"
              />
            </label>

            {deleteError && <Alert>{deleteError}</Alert>}

            <div className="btn-group" style={{ marginTop: "1rem" }}>
              <button type="submit" className="btn btn-danger" disabled={deleteMutation.isPending}>
                {deleteMutation.isPending ? <Spinner label="Deleting…" /> : "Delete Candidate"}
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
