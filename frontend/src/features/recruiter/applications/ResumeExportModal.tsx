import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ApiError } from "../../../lib/apiClient";
import { describeError } from "../../../lib/describeError";
import { triggerBlobDownload } from "../../../lib/downloadBlob";
import { Alert } from "../../../shared/components/Alert";
import { Modal } from "../../../shared/components/Modal";
import { Spinner } from "../../../shared/components/Spinner";
import { StillWorking } from "../../../shared/components/StillWorking";
import { useToast } from "../../../shared/components/ToastContext";
import { labelWithWait, useRetryAfter } from "../../../shared/hooks/useRetryAfter";
import type { ApplicationFilters } from "./applicationFilters";
import { downloadResumeExport, previewResumeExport } from "./api";
import {
  browserTimeZone,
  dateRangeSelection,
  formatBytes,
  localIsoDate,
  type ResumeExportSelection,
} from "./resumeExport";

/** What the modal downloads: a selection fixed by the menu choice, or a
 * custom date range HR picks here (on top of the list's other filters). */
export type ResumeExportSource =
  | { kind: "fixed"; title: string; description: string; selection: ResumeExportSelection }
  | { kind: "custom"; filters: ApplicationFilters };

/** Codes that mean the applications changed after the preview was shown. */
const STALE_CODES = new Set(["export_too_large", "no_resumes"]);

/**
 * Bulk resume download, step 2: the preview (counted on the server from the
 * resumes' stored details) and the confirmation. Nothing downloads until HR
 * confirms; the download resolves the selection again on the server, so a
 * stale preview can never widen it — its refusal refreshes the numbers.
 */
export function ResumeExportModal({
  source,
  token,
  onClose,
  onDownloaded,
}: {
  source: ResumeExportSource;
  token: string;
  onClose: () => void;
  onDownloaded?: () => void;
}) {
  const { showToast } = useToast();
  const ids = { from: useId(), to: useId() };
  const today = localIsoDate(new Date());
  const [range, setRange] = useState({ from: today, to: today });
  const [error, setError] = useState<string | null>(null);
  // "Too many downloads running" says how long to wait: the button stays
  // off until then. Nothing is downloaded again on its own.
  const retryWait = useRetryAfter();

  const rangeProblem =
    source.kind !== "custom"
      ? null
      : !range.from || !range.to
        ? "Choose both dates."
        : range.from > range.to
          ? "“From” can't be after “To”."
          : null;
  const selection: ResumeExportSelection | null =
    source.kind === "fixed"
      ? source.selection
      : rangeProblem
        ? null
        : dateRangeSelection(source.filters, range);

  const previewQuery = useQuery({
    queryKey: ["recruiter", "resume-export-preview", selection],
    queryFn: () => previewResumeExport(selection as ResumeExportSelection, token),
    enabled: selection !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const preview = previewQuery.data;

  const downloadMutation = useMutation({
    mutationFn: () => downloadResumeExport(selection as ResumeExportSelection, token),
    onSuccess: ({ blob, filename, headers }) => {
      const files = Number(headers?.get("X-Export-File-Count") ?? preview?.resumes_available ?? 0);
      const missing = Number(headers?.get("X-Export-Missing-Count") ?? 0);
      const isZip = blob.type === "application/zip" || (filename ?? "").endsWith(".zip");
      triggerBlobDownload(blob, filename ?? (isZip ? "resumes.zip" : "resume"));
      showToast(
        isZip
          ? `Downloaded ${files} resumes as a ZIP.${
              missing > 0 ? " Applications without a resume are listed in _download_report.csv." : ""
            }`
          : "Downloaded 1 resume.",
        "success",
      );
      onDownloaded?.();
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && STALE_CODES.has(err.code)) {
        setError(`${err.message} The applications changed since this preview; the numbers are updated.`);
        void previewQuery.refetch();
        return;
      }
      retryWait.noteError(err);
      setError(describeError(err, "Could not download the resumes."));
    },
  });

  const busy = downloadMutation.isPending;
  function close() {
    if (!busy) onClose();
  }

  const nothingToDownload = preview !== undefined && preview.resumes_available === 0;
  const canDownload =
    preview !== undefined &&
    !previewQuery.isFetching &&
    !nothingToDownload &&
    !preview.exceeds_limits &&
    !busy &&
    !retryWait.waiting;

  const title = source.kind === "fixed" ? source.title : "Download resumes — custom range";

  return (
    <Modal title={title} onClose={close}>
      <div className="stack-lg" style={{ gap: "1rem" }}>
        {source.kind === "fixed" ? (
          <p className="muted">{source.description}</p>
        ) : (
          <>
            <p className="muted">
              Applications received between these days (inclusive, in your timezone,{" "}
              {browserTimeZone()}), with the list&apos;s other filters.
            </p>
            <div className="field-row">
              <label className="field" htmlFor={ids.from}>
                <span>From</span>
                <input
                  id={ids.from}
                  type="date"
                  value={range.from}
                  max={range.to || undefined}
                  onChange={(e) => {
                    setRange({ ...range, from: e.target.value });
                    setError(null);
                  }}
                  disabled={busy}
                />
              </label>
              <label className="field" htmlFor={ids.to}>
                <span>To</span>
                <input
                  id={ids.to}
                  type="date"
                  value={range.to}
                  min={range.from || undefined}
                  onChange={(e) => {
                    setRange({ ...range, to: e.target.value });
                    setError(null);
                  }}
                  disabled={busy}
                />
              </label>
            </div>
            {rangeProblem && <Alert>{rangeProblem}</Alert>}
          </>
        )}

        {previewQuery.isFetching && !preview && <Spinner label="Counting resumes…" />}
        {previewQuery.isError && (
          <Alert>
            {describeError(previewQuery.error, "Could not count the resumes.")}
          </Alert>
        )}

        {preview && (
          <>
            <dl className="export-summary" aria-busy={previewQuery.isFetching}>
              <div>
                <dt>Matching applications</dt>
                <dd>{preview.matching_applications}</dd>
              </div>
              <div>
                <dt>Resumes available</dt>
                <dd>{preview.resumes_available}</dd>
              </div>
              <div>
                <dt>Missing resumes</dt>
                <dd>{preview.resumes_missing}</dd>
              </div>
              <div>
                <dt>Total size</dt>
                <dd>{formatBytes(preview.total_size_bytes)}</dd>
              </div>
            </dl>
            <p className="muted">
              One download holds up to {preview.limits.max_files} resumes and{" "}
              {formatBytes(preview.limits.max_bytes)}.{" "}
              {preview.delivery === "single"
                ? "This resume downloads in its original format."
                : preview.delivery === "zip"
                  ? "The resumes download as one ZIP file, with a report of anything left out."
                  : ""}
            </p>
            {nothingToDownload && (
              <Alert variant="info">
                {preview.matching_applications === 0
                  ? "No applications match this selection."
                  : "None of these applications has a resume to download."}
              </Alert>
            )}
            {preview.exceeds_limits && (
              <Alert variant="warning">
                {preview.exceeds_file_limit
                  ? `This selection has ${preview.resumes_available} resumes; one download can hold ${preview.limits.max_files}.`
                  : `These resumes total ${formatBytes(preview.total_size_bytes)}; one download can hold ${formatBytes(preview.limits.max_bytes)}.`}{" "}
                Narrow the filters or select fewer applications.
              </Alert>
            )}
          </>
        )}

        {error && (
          <Alert>
            {error}
            {retryWait.notice && ` ${retryWait.notice}`}
          </Alert>
        )}

        <div className="btn-group">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canDownload}
            onClick={() => {
              setError(null);
              downloadMutation.mutate();
            }}
          >
            {busy ? (
              <Spinner label="Preparing download…" />
            ) : preview?.delivery === "zip" ? (
              labelWithWait(`Download ZIP (${preview.resumes_available} resumes)`, retryWait.remaining)
            ) : (
              labelWithWait("Download resume", retryWait.remaining)
            )}
          </button>
          <button type="button" className="btn btn-ghost" onClick={close} disabled={busy}>
            Cancel
          </button>
        </div>
        <StillWorking active={busy}>Still preparing the download… large exports can take a minute.</StillWorking>
      </div>
    </Modal>
  );
}
