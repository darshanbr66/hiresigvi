import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../lib/apiClient";
import * as downloadBlob from "../../../lib/downloadBlob";
import { ToastProvider } from "../../../shared/components/ToastContext";
import * as api from "./api";
import { EMPTY_FILTERS } from "./applicationFilters";
import { ResumeExportModal, type ResumeExportSource } from "./ResumeExportModal";
import type { ResumeExportPreview, ResumeExportSelection } from "./resumeExport";

const SELECTION: ResumeExportSelection = { mode: "ids", application_ids: ["app-1", "app-2"] };
const FIXED: ResumeExportSource = {
  kind: "fixed",
  title: "Download selected resumes",
  description: "The 2 applications you selected.",
  selection: SELECTION,
};

function preview(overrides: Partial<ResumeExportPreview> = {}): ResumeExportPreview {
  return {
    matching_applications: 3,
    resumes_available: 2,
    resumes_missing: 1,
    total_size_bytes: 3 * 1024 * 1024,
    limits: { max_files: 100, max_bytes: 250 * 1024 * 1024 },
    exceeds_file_limit: false,
    exceeds_size_limit: false,
    exceeds_limits: false,
    delivery: "zip",
    ...overrides,
  };
}

function renderModal(source: ResumeExportSource = FIXED) {
  const onClose = vi.fn();
  const onDownloaded = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ResumeExportModal source={source} token="t" onClose={onClose} onDownloaded={onDownloaded} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { onClose, onDownloaded };
}

const zipButton = () => screen.getByRole("button", { name: /Download ZIP|Download resume/ });

describe("ResumeExportModal", () => {
  let save: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    save = vi.spyOn(downloadBlob, "triggerBlobDownload").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the preview's counts, size and limits before anything downloads", async () => {
    const previewSpy = vi.spyOn(api, "previewResumeExport").mockResolvedValue(preview());
    const download = vi.spyOn(api, "downloadResumeExport");
    renderModal();

    expect(await screen.findByText("Matching applications")).toBeInTheDocument();
    const value = (term: string) => screen.getByText(term).nextElementSibling?.textContent;
    expect(value("Matching applications")).toBe("3");
    expect(value("Resumes available")).toBe("2");
    expect(value("Missing resumes")).toBe("1");
    expect(value("Total size")).toBe("3.0 MB");
    expect(screen.getByText(/up to 100 resumes and 250\.0 MB/)).toBeInTheDocument();
    expect(previewSpy).toHaveBeenCalledWith(SELECTION, "t");
    expect(download).not.toHaveBeenCalled();
    expect(zipButton()).toHaveTextContent("Download ZIP (2 resumes)");
    expect(zipButton()).toBeEnabled();
  });

  it("downloads the ZIP on confirmation and reports what happened", async () => {
    vi.spyOn(api, "previewResumeExport").mockResolvedValue(preview());
    const blob = new Blob(["zip"], { type: "application/zip" });
    const download = vi.spyOn(api, "downloadResumeExport").mockResolvedValue({
      blob,
      filename: "resumes_2026-12-14_1030.zip",
      headers: new Headers({ "X-Export-File-Count": "2", "X-Export-Missing-Count": "1" }),
    });
    const { onClose, onDownloaded } = renderModal();
    fireEvent.click(await screen.findByRole("button", { name: "Download ZIP (2 resumes)" }));

    await waitFor(() => expect(save).toHaveBeenCalledWith(blob, "resumes_2026-12-14_1030.zip"));
    expect(download).toHaveBeenCalledWith(SELECTION, "t");
    expect(onDownloaded).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("says it is still preparing a slow export after ~8 seconds, without an estimate", async () => {
    vi.spyOn(api, "previewResumeExport").mockResolvedValue(preview());
    vi.spyOn(api, "downloadResumeExport").mockReturnValue(new Promise(() => {}));
    renderModal();
    const button = await screen.findByRole("button", { name: "Download ZIP (2 resumes)" });
    vi.useFakeTimers();
    fireEvent.click(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_000);
    });
    expect(screen.getByText("Preparing download…")).toBeInTheDocument();
    expect(screen.queryByText(/Still preparing the download/)).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.getByText(/Still preparing the download/)).toBeInTheDocument();
  });

  it("downloads a single resume as itself", async () => {
    vi.spyOn(api, "previewResumeExport").mockResolvedValue(
      preview({ matching_applications: 1, resumes_available: 1, resumes_missing: 0, delivery: "single" }),
    );
    const blob = new Blob(["%PDF"], { type: "application/pdf" });
    vi.spyOn(api, "downloadResumeExport").mockResolvedValue({
      blob,
      filename: "Asha_Rao_Data_Analyst_1a2b3c4d.pdf",
      headers: new Headers({ "X-Export-File-Count": "1" }),
    });
    renderModal();
    expect(await screen.findByText(/downloads in its original format/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download resume" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(blob, "Asha_Rao_Data_Analyst_1a2b3c4d.pdf"));
  });

  it("can't confirm when nothing has a resume", async () => {
    vi.spyOn(api, "previewResumeExport").mockResolvedValue(
      preview({ resumes_available: 0, resumes_missing: 3, total_size_bytes: 0, delivery: "none" }),
    );
    renderModal();
    expect(await screen.findByText("None of these applications has a resume to download.")).toBeInTheDocument();
    expect(zipButton()).toBeDisabled();
  });

  it("can't confirm when no application matches", async () => {
    vi.spyOn(api, "previewResumeExport").mockResolvedValue(
      preview({ matching_applications: 0, resumes_available: 0, resumes_missing: 0, delivery: "none" }),
    );
    renderModal();
    expect(await screen.findByText("No applications match this selection.")).toBeInTheDocument();
    expect(zipButton()).toBeDisabled();
  });

  it("can't confirm over the file limit or the size limit", async () => {
    const spy = vi.spyOn(api, "previewResumeExport").mockResolvedValue(
      preview({ resumes_available: 140, exceeds_file_limit: true, exceeds_limits: true }),
    );
    renderModal();
    expect(
      await screen.findByText(/This selection has 140 resumes; one download can hold 100\./),
    ).toBeInTheDocument();
    expect(zipButton()).toBeDisabled();

    spy.mockResolvedValue(
      preview({ total_size_bytes: 300 * 1024 * 1024, exceeds_size_limit: true, exceeds_limits: true }),
    );
    renderModal();
    expect(await screen.findByText(/These resumes total 300\.0 MB; one download can hold 250\.0 MB\./)).toBeInTheDocument();
  });

  it("refreshes a stale preview when the server refuses the download", async () => {
    const previewSpy = vi
      .spyOn(api, "previewResumeExport")
      .mockResolvedValueOnce(preview())
      .mockResolvedValue(preview({ resumes_available: 120, exceeds_file_limit: true, exceeds_limits: true }));
    vi.spyOn(api, "downloadResumeExport").mockRejectedValue(
      new ApiError("This selection has too many resumes.", 422, "export_too_large"),
    );
    renderModal();
    fireEvent.click(await screen.findByRole("button", { name: "Download ZIP (2 resumes)" }));

    expect(await screen.findByText(/changed since this preview/)).toBeInTheDocument();
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/This selection has 120 resumes/)).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });

  it("shows other download failures and stays open", async () => {
    vi.spyOn(api, "previewResumeExport").mockResolvedValue(preview());
    vi.spyOn(api, "downloadResumeExport").mockRejectedValue(
      new ApiError("You already have a resume download in progress.", 429, "export_in_progress"),
    );
    const { onClose } = renderModal();
    fireEvent.click(await screen.findByRole("button", { name: "Download ZIP (2 resumes)" }));
    expect(await screen.findByText("You already have a resume download in progress.")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("when the server is busy, says when to retry and keeps the button off until then", async () => {
    vi.spyOn(api, "previewResumeExport").mockResolvedValue(preview());
    const download = vi.spyOn(api, "downloadResumeExport").mockRejectedValue(
      new ApiError("Too many resume downloads are running right now. Try again in a minute.", 429, "export_busy", [], null, {
        retryAfterSeconds: 60,
      }),
    );
    renderModal();
    fireEvent.click(await screen.findByRole("button", { name: "Download ZIP (2 resumes)" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Try again in a minute\. You can try again in 1 minute\./);
    expect(screen.getByRole("button", { name: /^Download ZIP \(2 resumes\) \((1:00|0:59)\)$/ })).toBeDisabled();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("marks what isn't a failure as information or a warning, not an error", async () => {
    const spy = vi.spyOn(api, "previewResumeExport").mockResolvedValue(
      preview({ matching_applications: 0, resumes_available: 0, resumes_missing: 0, delivery: "none" }),
    );
    renderModal();
    expect((await screen.findByText("No applications match this selection.")).closest(".alert")).toHaveClass("alert-info");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    spy.mockResolvedValue(preview({ resumes_available: 140, exceeds_file_limit: true, exceeds_limits: true }));
    renderModal();
    expect((await screen.findByText(/This selection has 140 resumes/)).closest(".alert")).toHaveClass("alert-warning");
  });

  it("shows a failed preview", async () => {
    vi.spyOn(api, "previewResumeExport").mockRejectedValue(
      new ApiError("You do not have permission to perform this action.", 403, "forbidden"),
    );
    renderModal();
    expect(await screen.findByText("You do not have permission to perform this action.")).toBeInTheDocument();
    expect(zipButton()).toBeDisabled();
  });

  it("a custom range previews the chosen days in the browser's timezone, with the list's filters", async () => {
    const previewSpy = vi.spyOn(api, "previewResumeExport").mockResolvedValue(preview());
    renderModal({ kind: "custom", filters: { ...EMPTY_FILTERS, job: "job-1", appliedFrom: "2020-01-01" } });

    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-09-07" } });

    await waitFor(() =>
      expect(previewSpy).toHaveBeenLastCalledWith(
        {
          mode: "filters",
          filters: { job_id: "job-1", applied_from: "2026-09-01", applied_to: "2026-09-07" },
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        "t",
      ),
    );
  });

  it("an inverted custom range is not sent", async () => {
    const previewSpy = vi.spyOn(api, "previewResumeExport").mockResolvedValue(preview());
    renderModal({ kind: "custom", filters: EMPTY_FILTERS });
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(1));

    // "From" starts at today; a "To" before it inverts the range.
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2000-01-01" } });
    expect(await screen.findByText("“From” can't be after “To”.")).toBeInTheDocument();
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(zipButton()).toBeDisabled();
  });
});
