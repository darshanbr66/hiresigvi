import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConnectivity, reportConnectivityProblem, resetConnectivityForTests } from "../../lib/connectivity";
import { PendingPlaceholder } from "./PendingPlaceholder";
import { SkeletonCard, SkeletonTable } from "./Skeleton";

/** Whether `/healthz` (the connectivity probe) answers. */
const backend = { up: true };

async function goDown() {
  backend.up = false;
  act(() => reportConnectivityProblem());
  await waitFor(() => expect(getConnectivity().status).toBe("unreachable"));
}

describe("PendingPlaceholder", () => {
  beforeEach(() => {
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
    vi.unstubAllGlobals();
  });

  it("keeps the normal loading placeholder while the API is reachable", () => {
    render(
      <PendingPlaceholder what="reports">
        <p role="status">Loading report…</p>
      </PendingPlaceholder>,
    );
    expect(screen.getByText("Loading report…")).toBeInTheDocument();
    expect(screen.queryByText(/can't load right now/)).not.toBeInTheDocument();
  });

  it("during an outage, shows one contextual state with Retry, then the placeholder again once back", async () => {
    render(
      <PendingPlaceholder what="reports">
        <p role="status">Loading report…</p>
      </PendingPlaceholder>,
    );
    await goDown();

    expect(screen.queryByText("Loading report…")).not.toBeInTheDocument();
    expect(screen.getByText("Reports can't load right now")).toBeInTheDocument();
    // Doesn't repeat the banner's wording, and isn't an error.
    expect(screen.queryByText(/can't reach ZPHIREX/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    backend.up = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Loading report…")).toBeInTheDocument();
    expect(getConnectivity().status).toBe("online");
    expect(screen.queryByText(/can't load right now/)).not.toBeInTheDocument();
  });

  it("shows the outage state once per screen, however many sections are loading", async () => {
    render(
      <>
        <SkeletonTable columns={4} />
        <SkeletonCard />
        <SkeletonCard />
      </>,
    );
    await goDown();

    expect(screen.getAllByText(/can't load right now/)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    expect(document.querySelector(".skeleton")).toBeNull();
  });

  it("hands the message to the next placeholder when the first one finishes", async () => {
    const { rerender } = render(
      <>
        <PendingPlaceholder what="the funnel">
          <p>loading funnel</p>
        </PendingPlaceholder>
        <PendingPlaceholder what="applications">
          <p>loading applications</p>
        </PendingPlaceholder>
      </>,
    );
    await goDown();
    expect(screen.getByText("The funnel can't load right now")).toBeInTheDocument();

    rerender(
      <>
        <p>funnel content</p>
        <PendingPlaceholder what="applications">
          <p>loading applications</p>
        </PendingPlaceholder>
      </>,
    );
    expect(screen.getByText("Applications can't load right now")).toBeInTheDocument();
    expect(screen.getAllByText(/can't load right now/)).toHaveLength(1);
  });

  it("a quiet placeholder steps aside during an outage without showing the message", async () => {
    render(
      <PendingPlaceholder quiet>
        <p>hero skeleton</p>
      </PendingPlaceholder>,
    );
    expect(screen.getByText("hero skeleton")).toBeInTheDocument();
    await goDown();
    expect(screen.queryByText("hero skeleton")).not.toBeInTheDocument();
    expect(screen.queryByText(/can't load right now/)).not.toBeInTheDocument();
  });
});
