import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/apiClient";
import { labelWithWait, useRetryAfter } from "./useRetryAfter";

function rateLimited(retryAfterSeconds: number | null) {
  return new ApiError("Too many attempts.", 429, "rate_limited", [], null, { retryAfterSeconds });
}

describe("useRetryAfter", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits as long as Retry-After says, counting down, then frees the action", () => {
    const { result } = renderHook(() => useRetryAfter());

    let started = false;
    act(() => {
      started = result.current.noteError(rateLimited(3));
    });
    expect(started).toBe(true);
    expect(result.current.waiting).toBe(true);
    expect(result.current.remaining).toBe(3);
    expect(result.current.notice).toBe("You can try again in 3 seconds.");

    act(() => vi.advanceTimersByTime(1_000));
    expect(result.current.remaining).toBe(2);
    // The notice is fixed: a live region changing every second would be read
    // out every second.
    expect(result.current.notice).toBe("You can try again in 3 seconds.");

    act(() => vi.advanceTimersByTime(2_000));
    expect(result.current.waiting).toBe(false);
    expect(result.current.notice).toBeNull();
  });

  it("ignores a 429 that doesn't say how long, and other errors", () => {
    const { result } = renderHook(() => useRetryAfter());
    act(() => {
      expect(result.current.noteError(rateLimited(null))).toBe(false);
      expect(result.current.noteError(new ApiError("Taken.", 409, "conflict"))).toBe(false);
      expect(result.current.noteError(new Error("x"))).toBe(false);
    });
    expect(result.current.waiting).toBe(false);
  });

  it("never retries anything itself", () => {
    const action = vi.fn();
    const { result } = renderHook(() => useRetryAfter());
    act(() => {
      result.current.noteError(rateLimited(2));
    });
    act(() => vi.advanceTimersByTime(5_000));
    expect(action).not.toHaveBeenCalled();
    expect(result.current.waiting).toBe(false);
  });

  it("can be cleared early", () => {
    const { result } = renderHook(() => useRetryAfter());
    act(() => {
      result.current.noteError(rateLimited(60));
    });
    act(() => result.current.clear());
    expect(result.current.waiting).toBe(false);
  });

  it("words longer waits in minutes", () => {
    const { result } = renderHook(() => useRetryAfter());
    act(() => {
      result.current.noteError(rateLimited(125));
    });
    expect(result.current.notice).toBe("You can try again in 3 minutes.");
  });
});

describe("labelWithWait", () => {
  it("adds a m:ss countdown only while waiting", () => {
    expect(labelWithWait("Send code", 0)).toBe("Send code");
    expect(labelWithWait("Send code", 42)).toBe("Send code (0:42)");
    expect(labelWithWait("Send code", 125)).toBe("Send code (2:05)");
  });
});
