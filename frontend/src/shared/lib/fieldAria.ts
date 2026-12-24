/**
 * The aria props for a form control with an inline message
 * (docs/developer-guide.md § Alerts, toasts and form errors): `aria-invalid`
 * while there is a message, and `aria-describedby` pointing at the message
 * (`${id}-message`, rendered by `FormField` or `FieldError`) and the hint
 * (`${id}-hint`), so a screen reader reads both when the control is focused.
 */
export function fieldAria(id: string, message?: string | null, hint?: string) {
  const describedBy = [message ? `${id}-message` : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(" ");
  return {
    id,
    "aria-invalid": message ? true : undefined,
    "aria-describedby": describedBy || undefined,
  } as const;
}
