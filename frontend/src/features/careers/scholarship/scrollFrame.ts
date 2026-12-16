/**
 * One scroll/resize listener for the whole scholarship page, batched to one
 * call per animation frame. Everything that reacts to scrolling — the
 * header's shadow, the back-to-top ring, the grant photographs' parallax —
 * subscribes here instead of adding its own listener, and does its work by
 * writing to the DOM (a data attribute, a CSS variable), never by setting
 * React state on every frame.
 *
 * The window listeners exist only while something is subscribed, are
 * passive, and are removed (with any pending frame cancelled) when the last
 * subscriber leaves.
 */
type Listener = () => void;

const listeners = new Set<Listener>();
let frame: number | null = null;

const requestFrame: (callback: () => void) => number =
  typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
    ? (callback) => window.requestAnimationFrame(callback)
    : (callback) => window.setTimeout(callback, 16);
const cancelFrame: (id: number) => void =
  typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function"
    ? (id) => window.cancelAnimationFrame(id)
    : (id) => window.clearTimeout(id);

function run() {
  frame = null;
  listeners.forEach((listener) => listener());
}

function schedule() {
  if (frame === null) frame = requestFrame(run);
}

/** Calls `listener` now and once per frame in which the page scrolled or
 * resized; returns the unsubscribe function. */
export function onScrollFrame(listener: Listener): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
  }
  listener();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame !== null) cancelFrame(frame);
      frame = null;
    }
  };
}

/** Whether the visitor asked for reduced motion (false where unsupported). */
export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
