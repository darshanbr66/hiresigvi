/**
 * The inline message under one control in a staff (dashboard) form, linked
 * to the control by `fieldAria(fieldId, message)`. Not a live region: after a
 * failed submit `useFormErrorFocus` moves focus to the field (or to the
 * `FormErrorSummary`), and the message is read through aria-describedby.
 * The public application forms use `FormField`, which renders its own.
 *
 * Inside a wrapping `<label className="field">` the message would become
 * part of the control's accessible name, so give the label text an id and
 * the control `aria-labelledby` pointing at it (as JobsPage does).
 */
export function FieldError({ fieldId, message }: { fieldId: string; message?: string | null }) {
  if (!message) return null;
  return (
    <span id={`${fieldId}-message`} className="field-error">
      {message}
    </span>
  );
}
