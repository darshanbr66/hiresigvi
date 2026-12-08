/** A functional on/off switch for the control center.
 *
 * Colours (consistent across the control center, with a text state label so
 * colour is never the only signal):
 * - green: enabled (a healthy switch is on)
 * - red: disabled (a healthy switch is off)
 * - orange: a restrictive switch (e.g. maintenance mode) is on
 * - grey: a restrictive switch is off, or the switch is unavailable
 * - blue ring: the switch being changed right now (request in flight)
 */
export function Toggle({
  checked,
  onChange,
  label,
  tone = "NORMAL",
  disabled = false,
  pending = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  tone?: "NORMAL" | "RESTRICTIVE";
  disabled?: boolean;
  pending?: boolean;
}) {
  const state = disabled ? "unavailable" : checked ? (tone === "RESTRICTIVE" ? "warning" : "on") : tone === "RESTRICTIVE" ? "idle" : "off";
  const stateText = disabled ? "Unavailable" : checked ? "On" : "Off";
  return (
    <span className="cc-toggle-wrap">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        aria-busy={pending || undefined}
        disabled={disabled || pending}
        className={`cc-toggle cc-toggle-${state}${pending ? " cc-toggle-pending" : ""}`}
        onClick={() => onChange(!checked)}
      >
        <span className="cc-toggle-knob" aria-hidden="true" />
      </button>
      <span className={`cc-toggle-state cc-toggle-state-${state}`} aria-hidden="true">
        {pending ? "Saving…" : stateText}
      </span>
    </span>
  );
}
