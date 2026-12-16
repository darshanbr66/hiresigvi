import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackToTop } from "./BackToTop";

function setScroll({ y, height, viewport }: { y: number; height: number; viewport: number }) {
  Object.defineProperty(window, "scrollY", { configurable: true, value: y });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: viewport });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: height });
}

function ringOffset(): number {
  return Number((document.querySelector(".sx-totop-progress") as SVGCircleElement).style.strokeDashoffset);
}

const CIRCUMFERENCE = 2 * Math.PI * 22;

beforeEach(() => {
  setScroll({ y: 0, height: 5000, viewport: 1000 });
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("BackToTop", () => {
  it("is hidden and inert at the top, with an empty ring", () => {
    render(<BackToTop focusTargetId="target" />);
    const button = screen.getByRole("button", { name: "Back to top", hidden: true });
    expect(button).toHaveAttribute("data-visible", "false");
    expect(button).toHaveAttribute("inert");
    expect(ringOffset()).toBeCloseTo(CIRCUMFERENCE);
  });

  it("appears after scrolling and fills the ring with page progress", async () => {
    render(<BackToTop focusTargetId="target" />);
    const button = screen.getByRole("button", { name: "Back to top", hidden: true });

    act(() => {
      setScroll({ y: 2000, height: 5000, viewport: 1000 });
      window.dispatchEvent(new Event("scroll"));
    });
    // halfway: 2000 of 4000 scrollable pixels
    await waitFor(() => expect(button).toHaveAttribute("data-visible", "true"));
    expect(button).not.toHaveAttribute("inert");
    expect(ringOffset()).toBeCloseTo(CIRCUMFERENCE / 2);

    act(() => {
      setScroll({ y: 4000, height: 5000, viewport: 1000 });
      window.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(ringOffset()).toBeCloseTo(0));
  });

  it("hides again only near the top, so it can't flicker at the threshold", async () => {
    render(<BackToTop focusTargetId="target" />);
    const button = screen.getByRole("button", { name: "Back to top", hidden: true });
    const scrollTo = (y: number) =>
      act(() => {
        setScroll({ y, height: 5000, viewport: 1000 });
        window.dispatchEvent(new Event("scroll"));
      });

    scrollTo(500); // below the 60% "show" line
    await new Promise((r) => setTimeout(r, 40));
    expect(button).toHaveAttribute("data-visible", "false");
    scrollTo(700);
    await waitFor(() => expect(button).toHaveAttribute("data-visible", "true"));
    scrollTo(500); // between the lines: stays shown
    await new Promise((r) => setTimeout(r, 40));
    expect(button).toHaveAttribute("data-visible", "true");
    scrollTo(300); // under the 40% "hide" line
    await waitFor(() => expect(button).toHaveAttribute("data-visible", "false"));
    expect(button).toHaveAttribute("inert");
  });

  it("scrolls to the top and moves focus to the page heading", async () => {
    render(
      <>
        <h1 id="target">Heading</h1>
        <BackToTop focusTargetId="target" />
      </>,
    );
    act(() => {
      setScroll({ y: 3000, height: 5000, viewport: 1000 });
      window.dispatchEvent(new Event("scroll"));
    });
    const button = screen.getByRole("button", { name: "Back to top", hidden: true });
    await waitFor(() => expect(button).toHaveAttribute("data-visible", "true"));

    fireEvent.click(button);
    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
    expect(screen.getByRole("heading", { name: "Heading" })).toHaveFocus();
  });

  it("removes its scroll listener when unmounted", () => {
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<BackToTop focusTargetId="target" />);
    unmount();
    expect(remove).toHaveBeenCalledWith("scroll", expect.any(Function));
  });
});
