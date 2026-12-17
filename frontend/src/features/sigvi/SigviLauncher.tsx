import { forwardRef } from "react";
import { ZodiMascot } from "./ZodiMascot";

/** The floating launcher: Zodi the mascot, on its own — no label, no pill.
 * It floats gently and blinks now and then (both off under reduced motion);
 * on hover it lifts and tilts a little, on press it gives. The button
 * carries the accessible name; the mascot is decorative. */
export const SigviLauncher = forwardRef<
  HTMLButtonElement,
  { open: boolean; onOpen: () => void }
>(function SigviLauncher({ open, onOpen }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className="sigvi-launcher"
      aria-label="Open Zodi assistant"
      title="Open Zodi assistant"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls="sigvi-panel"
      aria-hidden={open}
      inert={open}
      onClick={onOpen}
    >
      <span className="sigvi-launcher-float">
        <ZodiMascot size={64} blink={!open} />
      </span>
    </button>
  );
});
