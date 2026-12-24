import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConnectivity, reportConnectivityProblem, resetConnectivityForTests } from "../../lib/connectivity";
import { SkeletonDetailBlocks, SkeletonQuestions, SkeletonRegion, SkeletonTable } from "./Skeleton";

describe("SkeletonRegion", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
    resetConnectivityForTests();
  });

  afterEach(() => {
    resetConnectivityForTests();
    vi.unstubAllGlobals();
  });

  it("announces one labelled status and hides the shapes from assistive tech", () => {
    const { container } = render(
      <SkeletonRegion label="Loading candidate preview" what="the preview">
        <SkeletonQuestions count={2} />
        <SkeletonDetailBlocks />
        <SkeletonTable columns={4} rows={2} />
      </SkeletonRegion>,
    );
    const region = screen.getByRole("status", { name: "Loading candidate preview" });
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(region.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelectorAll(".skeleton").length).toBeGreaterThan(10);
    expect(region).not.toHaveClass("loading-delayed");
  });

  it("can delay its appearance (CSS) so a quick load doesn't flash a skeleton", () => {
    render(
      <SkeletonRegion label="Loading participants" delayed>
        <SkeletonTable columns={8} />
      </SkeletonRegion>,
    );
    // Still in the tree (space reserved, still announced); only hidden briefly.
    expect(screen.getByRole("status", { name: "Loading participants" })).toHaveClass("loading-delayed");
  });

  it("during an outage, shows the contextual 'can't load right now' state once", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    render(
      <SkeletonRegion label="Loading participants" what="participants" delayed>
        <SkeletonTable columns={8} />
      </SkeletonRegion>,
    );
    act(() => reportConnectivityProblem());
    await waitFor(() => expect(getConnectivity().status).toBe("unreachable"));

    expect(screen.getByText("Participants can't load right now")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Loading participants" })).not.toBeInTheDocument();
    expect(screen.getAllByText(/can't load right now/)).toHaveLength(1);
  });
});
