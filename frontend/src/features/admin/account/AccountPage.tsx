import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { Alert } from "../../../shared/components/Alert";
import { PasswordInput } from "../../../shared/components/PasswordInput";
import { Spinner } from "../../../shared/components/Spinner";
import { useToast } from "../../../shared/components/ToastContext";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../../../types/auth";
import { changeOwnAdminPassword } from "../../auth/api";
import { useAuth } from "../../auth/AuthContext";

/**
 * The signed-in Super Admin's own account: change password. The current
 * password is required; on success the backend ends every session of the
 * account, so this signs out and returns to the sign-in page.
 */
export function AccountPage() {
  const { user, accessToken, logout } = useAuth();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!currentPassword) {
      setError("Enter your current password.");
      return;
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setError(`The new password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("The two new passwords don't match.");
      return;
    }
    setError(null);
    setIsSaving(true);
    try {
      await changeOwnAdminPassword(
        { current_password: currentPassword, new_password: newPassword },
        accessToken as string,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Unable to reach the server.");
      setIsSaving(false);
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    showToast("Your password was changed. Sign in with your new password.", "success");
    await logout();
    navigate("/recruiter/login", { replace: true });
  }

  return (
    <div className="stack-lg">
      <section>
        <h1>My account</h1>
        <p className="muted">
          {user?.full_name} · {user?.email}
        </p>
      </section>

      <section className="card">
        <h2>Change password</h2>
        <p className="muted">
          You'll be signed out of every session, including this one, and sign in again with the
          new password.
        </p>
        <form onSubmit={(event) => void handleSubmit(event)} noValidate>
          <label className="field">
            <span>Current password</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              maxLength={PASSWORD_MAX_LENGTH}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              disabled={isSaving}
            />
          </label>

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

          <button type="submit" className="btn btn-primary" disabled={isSaving}>
            {isSaving ? <Spinner label="Saving…" /> : "Change password"}
          </button>
        </form>
      </section>
    </div>
  );
}
