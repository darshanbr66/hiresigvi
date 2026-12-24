import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_VISIBLE_TOASTS, TOAST_DURATION_MS, ToastProvider, useToast } from "./ToastContext";

function Trigger({ title }: { title?: string }) {
  const { showToast } = useToast();
  return (
    <button type="button" onClick={() => showToast("Saved.", "success", title)}>
      trigger
    </button>
  );
}

describe("ToastProvider", () => {
  it("still renders a plain message toast with its variant and no heading", () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "trigger" }));

    const toast = screen.getByText("Saved.").closest(".toast");
    expect(toast).toHaveClass("toast-success");
    expect(toast?.querySelector(".toast-title")).toBeNull();
  });

  it("renders an optional title above the message", () => {
    render(
      <ToastProvider>
        <Trigger title="Assessment started" />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "trigger" }));

    expect(screen.getByText("Assessment started")).toHaveClass("toast-title");
    expect(screen.getByText("Saved.")).toBeInTheDocument();
  });

  it("can be dismissed", () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "trigger" }));

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    });

    expect(screen.queryByText("Saved.")).not.toBeInTheDocument();
  });
});

function Buttons() {
  const { showToast } = useToast();
  return (
    <>
      {(["success", "info", "warning", "error"] as const).map((variant) => (
        <button key={variant} type="button" onClick={() => showToast(`${variant} message`, variant)}>
          {variant}
        </button>
      ))}
      <button type="button" onClick={() => showToast("Plain message")}>
        default
      </button>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" onClick={() => showToast(`Error ${n}`, "error")}>
          {`error ${n}`}
        </button>
      ))}
      {[1, 2, 3, 4].map((n) => (
        <button key={`s${n}`} type="button" onClick={() => showToast(`Saved ${n}`, "success")}>
          {`success ${n}`}
        </button>
      ))}
      {[53, 52].map((seconds) => (
        <button
          key={`wait${seconds}`}
          type="button"
          onClick={() =>
            showToast(`Too many changes. You can try again in ${seconds} seconds.`, "error", "Setting not changed")
          }
        >
          {`refused ${seconds}`}
        </button>
      ))}
    </>
  );
}

function renderButtons() {
  render(
    <ToastProvider>
      <Buttons />
    </ToastProvider>,
  );
  return (name: string) => fireEvent.click(screen.getByRole("button", { name }));
}

describe("ToastProvider — durations, limits and announcements", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives every variant its own icon and class", () => {
    const click = renderButtons();
    for (const variant of ["success", "info", "warning"] as const) click(variant);
    for (const variant of ["success", "info", "warning"] as const) {
      const toast = screen.getByText(`${variant} message`).closest(".toast");
      expect(toast).toHaveClass(`toast-${variant}`);
      expect(toast?.querySelector(`[data-icon="status-${variant}"]`)).not.toBeNull();
    }
    click("error");
    const error = screen.getByText("error message").closest(".toast");
    expect(error?.querySelector('[data-icon="status-error"]')).not.toBeNull();
  });

  it("keeps the existing API: a toast without a variant is info", () => {
    const click = renderButtons();
    click("default");
    expect(screen.getByText("Plain message").closest(".toast")).toHaveClass("toast-info");
  });

  it("lets success leave after about five seconds, info and warning a little later", () => {
    const click = renderButtons();
    click("success");
    click("info");
    click("warning");

    act(() => vi.advanceTimersByTime(TOAST_DURATION_MS.success! - 1));
    expect(screen.getByText("success message")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByText("success message")).not.toBeInTheDocument();
    expect(TOAST_DURATION_MS.success).toBe(5000);

    act(() => vi.advanceTimersByTime(TOAST_DURATION_MS.info! - TOAST_DURATION_MS.success!));
    expect(screen.queryByText("info message")).not.toBeInTheDocument();
    expect(screen.getByText("warning message")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(TOAST_DURATION_MS.warning! - TOAST_DURATION_MS.info!));
    expect(screen.queryByText("warning message")).not.toBeInTheDocument();
  });

  it("never times an error out: it stays until dismissed", () => {
    const click = renderButtons();
    click("error");

    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(screen.getByText("error message")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("error message")).not.toBeInTheDocument();
  });

  it("does not stack the same message twice — it restarts the one showing", () => {
    const click = renderButtons();
    click("success");
    act(() => vi.advanceTimersByTime(4000));
    click("success");

    expect(screen.getAllByText("success message")).toHaveLength(1);
    // The timer restarted with the repeat, so it is still up 4s later...
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByText("success message")).toBeInTheDocument();
    // ...and leaves a full duration after the repeat.
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByText("success message")).not.toBeInTheDocument();
  });

  it("shows one toast for a refused action repeated while its rate-limit wait counts down", () => {
    // Found in the P0–P4 browser audit: the wait made each repeat a new message.
    const click = renderButtons();
    click("refused 53");
    act(() => vi.advanceTimersByTime(1000));
    click("refused 52");

    expect(screen.getAllByText(/Too many changes/)).toHaveLength(1);
    // The one showing takes the latest wait.
    expect(screen.getByText("Too many changes. You can try again in 52 seconds.")).toBeInTheDocument();
    // Still an error: it stays until dismissed.
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText(/Too many changes/)).toBeInTheDocument();
  });

  it("treats the same text in another variant as a different toast", () => {
    function Pair() {
      const { showToast } = useToast();
      return (
        <button type="button" onClick={() => { showToast("Same", "info"); showToast("Same", "warning"); }}>
          pair
        </button>
      );
    }
    render(
      <ToastProvider>
        <Pair />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "pair" }));
    expect(screen.getAllByText("Same")).toHaveLength(2);
  });

  it("shows at most three at once, replacing the oldest that would leave anyway", () => {
    const click = renderButtons();
    for (const n of [1, 2, 3, 4]) click(`success ${n}`);

    expect(document.querySelectorAll(".toast")).toHaveLength(MAX_VISIBLE_TOASTS);
    expect(MAX_VISIBLE_TOASTS).toBe(3);
    expect(screen.queryByText("Saved 1")).not.toBeInTheDocument();
    expect(screen.getByText("Saved 4")).toBeInTheDocument();
  });

  it("never drops an error to make room: extra errors wait for a free slot", () => {
    const click = renderButtons();
    for (const n of [1, 2, 3, 4]) click(`error ${n}`);

    expect(document.querySelectorAll(".toast")).toHaveLength(3);
    expect(screen.queryByText("Error 4")).not.toBeInTheDocument();

    // A success can't push an error out either; it waits too.
    click("success 1");
    expect(screen.queryByText("Saved 1")).not.toBeInTheDocument();

    fireEvent.click(within(screen.getByText("Error 1").closest(".toast") as HTMLElement).getByRole("button", { name: "Dismiss" }));
    expect(screen.getByText("Error 4")).toBeInTheDocument();
    expect(document.querySelectorAll(".toast")).toHaveLength(3);
  });

  it("replaces a timed toast before ever touching an error", () => {
    const click = renderButtons();
    click("error 1");
    click("error 2");
    click("success 1");
    click("success 2");

    expect(screen.getByText("Error 1")).toBeInTheDocument();
    expect(screen.getByText("Error 2")).toBeInTheDocument();
    expect(screen.queryByText("Saved 1")).not.toBeInTheDocument();
    expect(screen.getByText("Saved 2")).toBeInTheDocument();
  });

  it("announces errors assertively and everything else politely", () => {
    const click = renderButtons();
    click("success");
    click("error");

    const polite = screen.getByRole("status");
    expect(polite).toHaveAttribute("aria-live", "polite");
    expect(within(polite).getByText("success message")).toBeInTheDocument();
    expect(within(polite).queryByText("error message")).not.toBeInTheDocument();

    const assertive = screen.getByText("error message").closest(".toast-region");
    expect(assertive).toHaveAttribute("aria-live", "assertive");
  });

  it("keeps no empty alert on the page while no error is showing", () => {
    renderButtons();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("pauses a toast's timer while it is hovered", () => {
    const click = renderButtons();
    click("success");
    const toast = screen.getByText("success message").closest(".toast") as HTMLElement;

    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.getByText("success message")).toBeInTheDocument();

    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(TOAST_DURATION_MS.success!));
    expect(screen.queryByText("success message")).not.toBeInTheDocument();
  });
});
