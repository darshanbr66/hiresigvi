import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STILL_WORKING_AFTER_MS } from "../hooks/useStillWorking";
import { StillWorking } from "./StillWorking";

describe("StillWorking", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("says nothing for a request that finishes within ~8 seconds", () => {
    const { rerender } = render(<StillWorking active />);
    act(() => vi.advanceTimersByTime(STILL_WORKING_AFTER_MS - 1));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();

    rerender(<StillWorking active={false} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows one quiet status after ~8 seconds, with no progress estimate", () => {
    render(<StillWorking active />);
    // The live region is already there (empty), so the note is announced once.
    const region = screen.getByRole("status");
    act(() => vi.advanceTimersByTime(STILL_WORKING_AFTER_MS));
    expect(region).toHaveTextContent("Still working… this is taking longer than usual.");
    expect(region.textContent).not.toMatch(/%|\d/);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("takes custom wording, and starts the wait over for the next request", () => {
    const { rerender } = render(<StillWorking active>Still preparing the download…</StillWorking>);
    act(() => vi.advanceTimersByTime(STILL_WORKING_AFTER_MS));
    expect(screen.getByRole("status")).toHaveTextContent("Still preparing the download…");

    rerender(<StillWorking active={false}>Still preparing the download…</StillWorking>);
    rerender(<StillWorking active>Still preparing the download…</StillWorking>);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    act(() => vi.advanceTimersByTime(STILL_WORKING_AFTER_MS));
    expect(screen.getByRole("status")).toHaveTextContent("Still preparing the download…");
  });
});
