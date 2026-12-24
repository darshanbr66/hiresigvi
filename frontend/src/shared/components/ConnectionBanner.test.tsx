import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportConnectivityProblem, resetConnectivityForTests } from "../../lib/connectivity";
import { ConnectionBanner, RECOVERED_NOTICE_MS } from "./ConnectionBanner";

const backend = { up: true };

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("ConnectionBanner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
    resetConnectivityForTests();
    backend.up = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!backend.up) throw new TypeError("Failed to fetch");
        return new Response("{}", { status: 200 });
      }),
    );
  });

  afterEach(() => {
    resetConnectivityForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows nothing while the API is reachable", () => {
    render(<ConnectionBanner />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("shows one calm notice with Retry now during an outage, then 'Back online'", async () => {
    render(<ConnectionBanner />);
    backend.up = false;
    act(() => reportConnectivityProblem());
    await advance(0);

    const region = screen.getByRole("status");
    expect(region).toHaveTextContent("We can't reach ZPHIREX right now.");
    expect(region).toHaveTextContent("What's on this page is kept.");
    // Never phrased or styled as an error: no alert role, amber tone.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(region.querySelector(".connection-banner-warn")).not.toBeNull();

    backend.up = true;
    fireEvent.click(screen.getByRole("button", { name: /retry now/i }));
    await advance(0);
    expect(region).toHaveTextContent("Back online.");

    await advance(RECOVERED_NOTICE_MS);
    expect(region).toBeEmptyDOMElement();
  });

  it("says the browser is offline when it is", async () => {
    render(<ConnectionBanner />);
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    act(() => {
      window.dispatchEvent(new Event("offline"));
      reportConnectivityProblem();
    });
    await advance(0);

    expect(screen.getByRole("status")).toHaveTextContent("You're offline.");
  });
});
