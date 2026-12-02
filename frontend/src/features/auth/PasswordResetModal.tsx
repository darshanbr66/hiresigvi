import { useState, type FormEvent } from "react";
import { ApiError } from "../../lib/apiClient";
import { Alert } from "../../shared/components/Alert";
import { Modal } from "../../shared/components/Modal";
import { PasswordInput } from "../../shared/components/PasswordInput";
import { Spinner } from "../../shared/components/Spinner";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../../types/auth";

/**
 * Administrator sets a new password for another account (Org Admin for a
 * team member, Super Admin for an Org Admin). Write-only: no existing
 * password is ever shown or fetched — the backend hashes the new one and
 * ends the account's existing sessions. The fields are local state only and
 * are discarded when the dialog closes.
 */
export function PasswordResetModal({
  accountName,
  accountEmail,
  onSubmit,
  onClose,
}: {
  accountName: string;
  accountEmail: string;
  onSubmit: (newPassword: string) => Promise<void>;
  onClose: () => void;
}) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  function close() {
    if (!isSaving) onClose();
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setError(`The password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("The two passwords don't match.");
      return;
    }
    setError(null);
    setIsSaving(true);
    try {
      await onSubmit(newPassword);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Unable to reach the server.");
      setIsSaving(false);
    }
  }

  return (
    <Modal title="Reset password" onClose={close}>
      <form onSubmit={(event) => void handleSubmit(event)} noValidate>
        <p>
          <strong>Account:</strong> {accountName}
          <br />
          <strong>Email:</strong> {accountEmail}
        </p>
        <p className="muted">
          Sets a new password for this account. They are signed out of every existing session
          and sign in again with the new password. This is recorded in Activities.
        </p>

        <label className="field">
          <span>New password</span>
          <PasswordInput
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            disabled={isSaving}
          />
          <span className="field-hint">At least {PASSWORD_MIN_LENGTH} characters.</span>
        </label>

        <label className="field">
          <span>Confirm new password</span>
          <PasswordInput
            autoComplete="new-password"
            required
            maxLength={PASSWORD_MAX_LENGTH}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={isSaving}
          />
        </label>

        {error && <Alert>{error}</Alert>}

        <div className="btn-group" style={{ marginTop: "1rem" }}>
          <button type="submit" className="btn btn-primary" disabled={isSaving}>
            {isSaving ? <Spinner label="Saving…" /> : "Reset password"}
          </button>
          <button type="button" className="btn btn-ghost" onClick={close} disabled={isSaving}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}
