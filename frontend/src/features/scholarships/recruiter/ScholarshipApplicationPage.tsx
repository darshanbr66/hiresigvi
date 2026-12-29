import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { describeError } from "../../../lib/describeError";
import { triggerBlobDownload } from "../../../lib/downloadBlob";
import { ActionsMenu } from "../../../shared/components/ActionsMenu";
import { Alert } from "../../../shared/components/Alert";
import { BackLink } from "../../../shared/components/BackLink";
import { ResumePreviewModal } from "../../../shared/components/ResumePreviewModal";
import { SkeletonTable } from "../../../shared/components/Skeleton";
import { Spinner } from "../../../shared/components/Spinner";
import { useToast } from "../../../shared/components/ToastContext";
import {
  APPLICATION_STATUS_LABELS,
  EDUCATION_LEVEL_LABELS,
  type ScholarshipApplicationStatus,
} from "../../../types/scholarship";
import { useAuth } from "../../auth/AuthContext";
import {
  changeScholarshipApplicationStatus,
  downloadScholarshipResume,
  findScholarshipApplication,
  getScholarship,
  getScholarshipApplication,
} from "../api";
import { APPLICATION_STATUS_BADGE, APPLICATION_TRANSITIONS, MANAGE_ROLES, formatDateTime } from "../format";
import { useApplicationDelete } from "./useApplicationDelete";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="detail-row">
      <span className="detail-row-label">{label}</span>
      <div>{children}</div>
    </div>
  );
}

function fileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** One scholarship application: what the applicant declared, the exact
 * terms they accepted, their resume, and HR's review status. Status
 * changes send no email — HR contacts candidates directly. */
export function ScholarshipApplicationPage() {
  const { scholarshipId = "", applicationId = "" } = useParams<{ scholarshipId: string; applicationId: string }>();
  const { accessToken, user } = useAuth();
  const token = accessToken as string;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const canManage = user?.roles.some((r) => MANAGE_ROLES.includes(r)) ?? false;
  const [nextStatus, setNextStatus] = useState<ScholarshipApplicationStatus | "">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const key = ["recruiter", "scholarship", scholarshipId, "application", applicationId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getScholarshipApplication(scholarshipId, applicationId, token),
    enabled: accessToken !== null,
  });
  const scholarship = useQuery({
    queryKey: ["recruiter", "scholarship", scholarshipId],
    queryFn: () => getScholarship(scholarshipId, token),
    enabled: accessToken !== null,
  });

  // The note field starts from the saved note, and follows it after each
  // status change (adjusting state during render, not in an effect).
  const [noteSyncedFor, setNoteSyncedFor] = useState<string | null>(null);
  const noteVersion = query.data ? `${query.data.id}:${query.data.status_changed_at ?? ""}` : null;
  if (query.data && noteVersion !== noteSyncedFor) {
    setNoteSyncedFor(noteVersion);
    setNote(query.data.review_note ?? "");
  }

  const statusMutation = useMutation({
    mutationFn: () =>
      changeScholarshipApplicationStatus(
        scholarshipId,
        applicationId,
        { status: nextStatus as ScholarshipApplicationStatus, note: note.trim() || null },
        token,
      ),
    onSuccess: (saved) => {
      queryClient.setQueryData(key, saved);
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarship", scholarshipId, "applications"] });
      showToast(`Status updated to ${APPLICATION_STATUS_LABELS[saved.status]}.`, "success");
      setNextStatus("");
    },
    onError: (err) => setError(describeError(err)),
  });

  const download = useMutation({
    mutationFn: () => downloadScholarshipResume(scholarshipId, applicationId, token),
    onSuccess: ({ blob, filename }) =>
      triggerBlobDownload(blob, filename ?? query.data?.resume_filename ?? "resume.pdf"),
    onError: (err) => setDownloadError(describeError(err, "Could not download the resume.")),
  });

  const deletion = useApplicationDelete({
    scholarshipId,
    token,
    roles: user?.roles ?? [],
    onDeleted: () => {
      navigate(`/recruiter/scholarships/${scholarshipId}`);
      // This application is gone: drop it first so it isn't fetched again.
      queryClient.removeQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarship", scholarshipId] });
      void queryClient.invalidateQueries({ queryKey: ["recruiter", "scholarships"] });
    },
  });

  const back = (
    <p>
      <BackLink to={`/recruiter/scholarships/${scholarshipId}`}>
        Back to {scholarship.data?.title ?? "scholarship"}
      </BackLink>
    </p>
  );

  if (query.isPending) return <SkeletonTable columns={2} />;
  if (query.isError) {
    return (
      <div className="stack-lg">
        {back}
        <Alert>{describeError(query.error, "Could not load the application.")}</Alert>
      </div>
    );
  }

  const a = query.data;
  const moves = APPLICATION_TRANSITIONS[a.status];

  return (
    <div className="stack-lg">
      {back}
      <div className="page-header">
        <div>
          <h1>{a.full_name}</h1>
          <span className={`badge ${APPLICATION_STATUS_BADGE[a.status]}`}>{APPLICATION_STATUS_LABELS[a.status]}</span>
          {scholarship.data && <p className="muted">{scholarship.data.title}</p>}
        </div>
        <div className="btn-group">
          <button type="button" className="btn btn-primary" onClick={() => { setDownloadError(null); download.mutate(); }} disabled={download.isPending}>
            {download.isPending ? <Spinner label="Downloading…" /> : "Download resume"}
          </button>
          {deletion.label && (
            <ActionsMenu
              label="More application actions"
              items={[{ label: deletion.label, danger: true, onSelect: () => deletion.requestDelete(a) }]}
            />
          )}
        </div>
      </div>
      {a.deleted_at && (
        <Alert variant="info">
          This application was deleted from the applicant list on {formatDateTime(a.deleted_at)}.
        </Alert>
      )}
      {deletion.error && <Alert>{deletion.error}</Alert>}
      {downloadError && <Alert>{downloadError}</Alert>}

      <div className="detail-grid">
        <section className="card stack-sm">
          <h2>Applicant</h2>
          <Row label="Email">
            <a href={`mailto:${a.email}`}>{a.email}</a>
            <span className="cell-sub">Verified {formatDateTime(a.email_verified_at)}</span>
          </Row>
          <Row label="Phone">
            <a href={`tel:${a.phone}`}>{a.phone}</a>
          </Row>
          <Row label="Education">
            {EDUCATION_LEVEL_LABELS[a.education_level]}, year {a.study_year}
            <span className="cell-sub">{a.specialization}</span>
          </Row>
          <Row label="Institution">{a.institution_name}</Row>
          <Row label="Submitted">{formatDateTime(a.submitted_at)}</Row>
          <Row label="Resume">
            {/* Opens the PDF through the same authenticated, organization-scoped
                endpoint as Download resume; the preview offers a download too. */}
            <button
              type="button"
              className="link-button"
              onClick={() => setPreviewing(true)}
              aria-label={`Open resume ${a.resume_filename}`}
            >
              {a.resume_filename}
            </button>
            <span className="cell-sub">{fileSize(a.resume_size_bytes)} · PDF</span>
          </Row>
        </section>

        <section className="card stack-sm">
          <h2>Review</h2>
          <Row label="Status">
            {APPLICATION_STATUS_LABELS[a.status]}
            {a.status_changed_at && (
              <span className="cell-sub">
                {formatDateTime(a.status_changed_at)}
                {a.status_changed_by_name ? ` by ${a.status_changed_by_name}` : ""}
              </span>
            )}
          </Row>
          {a.review_note && (
            <Row label="Note">
              <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{a.review_note}</p>
            </Row>
          )}
          {a.status === "SHORTLISTED" && (
            <p className="field-hint">The applicant sees "Under review" until a final decision.</p>
          )}
          {canManage && moves.length > 0 && (
            <form
              className="stack-sm"
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                if (nextStatus) statusMutation.mutate();
              }}
            >
              <label className="field">
                <span>Move to</span>
                <select
                  value={nextStatus}
                  onChange={(e) => setNextStatus(e.target.value as ScholarshipApplicationStatus | "")}
                  disabled={statusMutation.isPending}
                >
                  <option value="">Choose a status…</option>
                  {moves.map((m) => (
                    <option key={m} value={m}>
                      {APPLICATION_STATUS_LABELS[m]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>
                  Review note <span className="optional-mark">(Optional, internal)</span>
                </span>
                <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} disabled={statusMutation.isPending} />
              </label>
              <p className="field-hint">No email is sent — contact the applicant directly about the outcome.</p>
              {error && <Alert>{error}</Alert>}
              <div className="btn-group">
                <button type="submit" className="btn btn-primary" disabled={!nextStatus || statusMutation.isPending}>
                  {statusMutation.isPending ? <Spinner label="Saving…" /> : "Update status"}
                </button>
              </div>
            </form>
          )}
        </section>
      </div>

      <section className="card stack-sm">
        <h2>Terms accepted</h2>
        <p className="muted">
          Version {a.terms_version_accepted}, accepted {formatDateTime(a.terms_accepted_at)}
        </p>
        <p style={{ whiteSpace: "pre-wrap" }}>{a.terms_text_accepted}</p>
      </section>

      {deletion.dialog}
      {previewing && (
        <ResumePreviewModal
          filename={a.resume_filename}
          fetchResume={() => downloadScholarshipResume(scholarshipId, applicationId, token)}
          onClose={() => setPreviewing(false)}
        />
      )}
    </div>
  );
}

/** Where an in-app "new scholarship application" notification links: it
 * knows only the application, so look up its scholarship and redirect. */
export function ScholarshipApplicationRedirect() {
  const { applicationId = "" } = useParams<{ applicationId: string }>();
  const { accessToken } = useAuth();
  const query = useQuery({
    queryKey: ["recruiter", "scholarship-application", applicationId],
    queryFn: () => findScholarshipApplication(applicationId, accessToken as string),
    enabled: accessToken !== null,
  });
  if (query.isPending) return <SkeletonTable columns={2} />;
  if (query.isError) {
    return (
      <div className="stack-lg">
        <p>
          <BackLink to="/recruiter/scholarships">Back to scholarships</BackLink>
        </p>
        <Alert>{describeError(query.error, "Could not load the application.")}</Alert>
      </div>
    );
  }
  return (
    <Navigate
      replace
      to={`/recruiter/scholarships/${query.data.scholarship_id}/applications/${query.data.id}`}
    />
  );
}
