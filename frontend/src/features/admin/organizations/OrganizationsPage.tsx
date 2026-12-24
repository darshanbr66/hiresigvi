import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { describeError, describeErrorWithWait, fieldErrorsFrom, otherIssuesMessage } from "../../../lib/describeError";
import { Alert } from "../../../shared/components/Alert";
import { FieldError } from "../../../shared/components/FieldError";
import { FormErrorSummary, type FormIssue } from "../../../shared/components/FormErrorSummary";
import { useFormErrorFocus } from "../../../shared/hooks/useFormErrorFocus";
import { labelWithWait, useRetryAfter } from "../../../shared/hooks/useRetryAfter";
import { fieldAria } from "../../../shared/lib/fieldAria";
import { Modal } from "../../../shared/components/Modal";
import { useToast } from "../../../shared/components/ToastContext";
import { useAuth } from "../../auth/AuthContext";
import type { OrganizationResponse, UserResponse } from "../../../types/auth";
import {
  createOrganization,
  listOrganizationAdmins,
  listOrganizations,
  resetOrganizationAdminPassword,
  updateOrganizationSettings,
} from "../../auth/api";
import { PasswordResetModal } from "../../auth/PasswordResetModal";
import { controlCenterApi } from "../controlCenter/api";
import { useSelectedOrganization } from "../controlCenter/SelectedOrganization";
import { Toggle } from "../controlCenter/Toggle";
import type { OrganizationStats } from "../../../types/controlCenter";
import { PendingPlaceholder } from "../../../shared/components/PendingPlaceholder";

/** The registration form's fields, by the API's field names. */
const ORG_FIELDS = {
  name: "name",
  slug: "slug",
  admin_full_name: "admin_full_name",
  admin_email: "admin_email",
  admin_password: "admin_password",
} as const;
type OrgField = (typeof ORG_FIELDS)[keyof typeof ORG_FIELDS];
const ORG_FIELD_LABELS: [OrgField, string][] = [
  ["name", "Organization name"],
  ["slug", "Slug"],
  ["admin_full_name", "Admin full name"],
  ["admin_email", "Admin email"],
  ["admin_password", "Admin temporary password"],
];

const ORGANIZATIONS_QUERY_KEY = ["admin", "organizations"];
const DIRECTORY_QUERY_KEY = ["control-center", "directory"];

/** Active/suspended switch. Suspending signs the organization's staff out,
 * blocks their sign-in and closes its careers site; it is reversible and
 * audited. The switch moves at once and goes back if the request fails. */
function StatusCell({ org, stats }: { org: OrganizationResponse; stats: OrganizationStats | undefined }) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { organization: selected, select } = useSelectedOrganization();
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const active = optimistic ?? (stats?.organization.status ?? org.status) === "ACTIVE";
  const mutation = useMutation({
    mutationFn: (next: boolean) =>
      controlCenterApi.setStatus(accessToken as string, org.id, next ? "ACTIVE" : "SUSPENDED"),
    onMutate: (next) => setOptimistic(next),
    onSuccess: (updated) => {
      showToast(`${updated.name} is now ${updated.status === "ACTIVE" ? "active" : "suspended"}.`, "success");
      if (selected?.id === updated.id) select(updated);
      void queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: DIRECTORY_QUERY_KEY });
    },
    onError: (error) => showToast(describeErrorWithWait(error, "The status could not be changed."), "error"),
    onSettled: () => setOptimistic(null),
  });
  return (
    <Toggle
      label={`${org.name} active`}
      checked={active}
      pending={mutation.isPending}
      onChange={(next) => mutation.mutate(next)}
    />
  );
}

/** Inline editor for the organization's careers contact email — the address
 * candidates see on the careers site and in system emails ("need to update
 * your information? contact ..."). Configuration, never hardcoded. */
function CareersContactCell({ org }: { org: OrganizationResponse }) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(org.careers_contact_email ?? "");
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      updateOrganizationSettings(
        org.id,
        { careers_contact_email: value.trim() || null },
        accessToken as string,
      ),
    onSuccess: () => {
      setEditing(false);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_QUERY_KEY });
    },
    onError: (err) => setError(describeError(err, "Could not save.")),
  });

  if (!editing) {
    return (
      <span className="contact-cell">
        {org.careers_contact_email ?? <span className="muted">Not set</span>}
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setValue(org.careers_contact_email ?? "");
            setEditing(true);
          }}
          aria-label={`Edit careers contact for ${org.name}`}
        >
          Edit
        </button>
      </span>
    );
  }

  return (
    <form
      className="contact-cell"
      onSubmit={(event) => {
        event.preventDefault();
        mutation.mutate();
      }}
    >
      <input
        type="email"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="careers@company.com"
        aria-label={`Careers contact email for ${org.name}`}
        disabled={mutation.isPending}
      />
      <button type="submit" className="btn btn-primary btn-sm" disabled={mutation.isPending}>
        {mutation.isPending ? "Saving…" : "Save"}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
        Cancel
      </button>
      {error && <span className="field-error">{error}</span>}
    </form>
  );
}

/** The organization's Org Admin accounts, each with a password reset. No
 * password is ever fetched or shown — the reset is write-only. */
function OrgAdminsDialog({ org, onClose }: { org: OrganizationResponse; onClose: () => void }) {
  const { accessToken } = useAuth();
  const { showToast } = useToast();
  const [pendingReset, setPendingReset] = useState<UserResponse | null>(null);

  const adminsQuery = useQuery({
    queryKey: ["admin", "organizations", org.id, "admins"],
    queryFn: () => listOrganizationAdmins(org.id, accessToken as string),
    enabled: accessToken !== null,
  });

  if (pendingReset) {
    return (
      <PasswordResetModal
        accountName={pendingReset.full_name}
        accountEmail={pendingReset.email}
        onClose={() => setPendingReset(null)}
        onSubmit={async (newPassword) => {
          await resetOrganizationAdminPassword(
            org.id,
            pendingReset.id,
            { new_password: newPassword },
            accessToken as string,
          );
          showToast(`${pendingReset.full_name}'s password was reset.`, "success");
          setPendingReset(null);
        }}
      />
    );
  }

  return (
    <Modal title={`Org admins — ${org.name}`} onClose={onClose} wide>
      {adminsQuery.isPending && <PendingPlaceholder><p role="status">Loading admins…</p></PendingPlaceholder>}
      {adminsQuery.isError && (
        <Alert>
          {describeError(adminsQuery.error, "Could not load this organization's admins.")}
        </Alert>
      )}
      {adminsQuery.isSuccess &&
        (adminsQuery.data.length === 0 ? (
          <p className="muted">This organization has no Org Admin accounts.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {adminsQuery.data.map((admin) => (
                  <tr key={admin.id}>
                    <td>{admin.full_name}</td>
                    <td>{admin.email}</td>
                    <td>
                      <span className={`badge ${admin.is_active ? "badge-active" : "badge-inactive"}`}>
                        {admin.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setPendingReset(admin)}
                        aria-label={`Reset password for ${admin.full_name}`}
                      >
                        Reset password
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      <div className="btn-group" style={{ marginTop: "1rem" }}>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/**
 * Platform-admin console: bootstraps a brand-new tenant (Organization +
 * its first ORG_ADMIN user) in one call — see
 * backend/app/services/organization_service.py::bootstrap_organization.
 * This is the real "register a new organization" flow; there is no
 * separate public self-serve signup in Phase 2 (only a SUPER_ADMIN can
 * create a tenant, since a tenant with zero users has nobody to manage it).
 */
export function OrganizationsPage() {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();

  const organizationsQuery = useQuery({
    queryKey: ORGANIZATIONS_QUERY_KEY,
    queryFn: () => listOrganizations(accessToken as string),
    enabled: accessToken !== null,
  });
  const directoryQuery = useQuery({
    queryKey: [...DIRECTORY_QUERY_KEY, ""],
    queryFn: () => controlCenterApi.directory(accessToken as string),
    enabled: accessToken !== null,
  });
  const statsById = new Map(directoryQuery.data?.map((d) => [d.organization.id, d]) ?? []);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [adminFullName, setAdminFullName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [justCreatedSlug, setJustCreatedSlug] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<OrgField, string>>>({});
  const { summaryRef, focusProblems } = useFormErrorFocus();
  // Admin changes are rate limited; a 429 says how long to wait.
  const retryWait = useRetryAfter();
  const fieldIds: Record<OrgField, string> = {
    name: useId(),
    slug: useId(),
    admin_full_name: useId(),
    admin_email: useId(),
    admin_password: useId(),
  };
  const formIssues: FormIssue[] = ORG_FIELD_LABELS.flatMap(([key, label]) =>
    fieldErrors[key] ? [{ fieldId: fieldIds[key], label, message: fieldErrors[key] as string }] : [],
  );
  /** Edits a field and drops the server's complaint about it. */
  function edit(key: OrgField, setter: (value: string) => void, value: string) {
    setter(value);
    if (fieldErrors[key]) setFieldErrors(({ [key]: _dropped, ...rest }) => rest);
  }
  const [adminsOrg, setAdminsOrg] = useState<OrganizationResponse | null>(null);

  const createOrgMutation = useMutation({
    mutationFn: () =>
      createOrganization(
        {
          name,
          slug,
          admin_full_name: adminFullName,
          admin_email: adminEmail,
          admin_password: adminPassword,
        },
        accessToken as string,
      ),
    onSuccess: (created) => {
      setJustCreatedSlug(created.slug);
      setName("");
      setSlug("");
      setAdminFullName("");
      setAdminEmail("");
      setAdminPassword("");
      setFormError(null);
      setFieldErrors({});
      void queryClient.invalidateQueries({ queryKey: ORGANIZATIONS_QUERY_KEY });
    },
    onError: (err) => {
      setJustCreatedSlug(null);
      retryWait.noteError(err);
      const { fieldErrors: placed, others } = fieldErrorsFrom(err, ORG_FIELDS);
      const invalid = ORG_FIELD_LABELS.map(([key]) => key).filter((key) => placed[key]);
      setFieldErrors(placed);
      if (invalid.length > 0) {
        // Each problem under its own field, once.
        setFormError(otherIssuesMessage(others));
        focusProblems(invalid.map((key) => fieldIds[key]));
        return;
      }
      setFormError(describeError(err, "Could not create the organization."));
    },
  });

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    createOrgMutation.mutate();
  }

  return (
    <div className="stack-lg">
      <section>
        <h1>Organizations</h1>
        <p className="muted">Every tenant on the platform, with live counts. Users are shown as active / total.</p>
      </section>

      {organizationsQuery.isPending && <PendingPlaceholder><p role="status">Loading organizations…</p></PendingPlaceholder>}
      {organizationsQuery.isError && (
        <Alert>
          {describeError(organizationsQuery.error, "Could not load organizations.")}
        </Alert>
      )}

      {organizationsQuery.isSuccess && (
        <section>
          {organizationsQuery.data.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-title">No organizations yet</p>
              <p>Create the first one below.</p>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Slug</th>
                    <th>Active</th>
                    <th>Users</th>
                    <th>Candidates</th>
                    <th>Applications</th>
                    <th>Open jobs</th>
                    <th>Careers contact</th>
                    <th>Created</th>
                    <th>Org admins</th>
                  </tr>
                </thead>
                <tbody>
                  {organizationsQuery.data.map((org) => (
                    <tr key={org.id}>
                      <td>{org.name}</td>
                      <td>
                        <code>{org.slug}</code>
                      </td>
                      <td>
                        <StatusCell org={org} stats={statsById.get(org.id)} />
                      </td>
                      <td>
                        {statsById.get(org.id)
                          ? `${statsById.get(org.id)?.active_users} / ${statsById.get(org.id)?.users}`
                          : "—"}
                      </td>
                      <td>{statsById.get(org.id)?.candidates ?? "—"}</td>
                      <td>{statsById.get(org.id)?.applications ?? "—"}</td>
                      <td>{statsById.get(org.id)?.open_jobs ?? "—"}</td>
                      <td>
                        <CareersContactCell org={org} />
                      </td>
                      <td>{new Date(org.created_at).toLocaleDateString()}</td>
                      <td>
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => setAdminsOrg(org)}
                          aria-label={`Manage org admins of ${org.name}`}
                        >
                          Manage
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {adminsOrg && <OrgAdminsDialog org={adminsOrg} onClose={() => setAdminsOrg(null)} />}

      <section className="card">
        <h2>Register a new organization</h2>
        <p className="muted">
          Creates the tenant and its first ORG_ADMIN account together — that admin can then sign
          in and invite the rest of their team from the Users page.
        </p>
        <form onSubmit={handleSubmit} noValidate>
          <FormErrorSummary ref={summaryRef} issues={formIssues} />
          <label className="field">
            <span id={`${fieldIds.name}-label`}>Organization name</span>
            <input
              aria-labelledby={`${fieldIds.name}-label`}
              {...fieldAria(fieldIds.name, fieldErrors.name)}
              required
              value={name}
              onChange={(e) => edit("name", setName, e.target.value)}
              disabled={createOrgMutation.isPending}
            />
            <FieldError fieldId={fieldIds.name} message={fieldErrors.name} />
          </label>

          <label className="field">
            <span id={`${fieldIds.slug}-label`}>Slug</span>
            <input
              aria-labelledby={`${fieldIds.slug}-label`}
              {...fieldAria(fieldIds.slug, fieldErrors.slug, `${fieldIds.slug}-hint`)}
              required
              pattern="^[a-z0-9]+(-[a-z0-9]+)*$"
              placeholder="acme-corp"
              value={slug}
              onChange={(e) => edit("slug", setSlug, e.target.value)}
              disabled={createOrgMutation.isPending}
            />
            <FieldError fieldId={fieldIds.slug} message={fieldErrors.slug} />
            <span id={`${fieldIds.slug}-hint`} className="field-hint">
              Lowercase letters, digits, and single hyphens only.
            </span>
          </label>

          <label className="field">
            <span id={`${fieldIds.admin_full_name}-label`}>Admin full name</span>
            <input
              aria-labelledby={`${fieldIds.admin_full_name}-label`}
              {...fieldAria(fieldIds.admin_full_name, fieldErrors.admin_full_name)}
              required
              value={adminFullName}
              onChange={(e) => edit("admin_full_name", setAdminFullName, e.target.value)}
              disabled={createOrgMutation.isPending}
            />
            <FieldError fieldId={fieldIds.admin_full_name} message={fieldErrors.admin_full_name} />
          </label>

          <label className="field">
            <span id={`${fieldIds.admin_email}-label`}>Admin email</span>
            <input
              aria-labelledby={`${fieldIds.admin_email}-label`}
              {...fieldAria(fieldIds.admin_email, fieldErrors.admin_email)}
              type="email"
              required
              value={adminEmail}
              onChange={(e) => edit("admin_email", setAdminEmail, e.target.value)}
              disabled={createOrgMutation.isPending}
            />
            <FieldError fieldId={fieldIds.admin_email} message={fieldErrors.admin_email} />
          </label>

          <label className="field">
            <span id={`${fieldIds.admin_password}-label`}>Admin temporary password</span>
            <input
              aria-labelledby={`${fieldIds.admin_password}-label`}
              {...fieldAria(fieldIds.admin_password, fieldErrors.admin_password, `${fieldIds.admin_password}-hint`)}
              type="password"
              required
              minLength={10}
              value={adminPassword}
              onChange={(e) => edit("admin_password", setAdminPassword, e.target.value)}
              disabled={createOrgMutation.isPending}
            />
            <FieldError fieldId={fieldIds.admin_password} message={fieldErrors.admin_password} />
            <span id={`${fieldIds.admin_password}-hint`} className="field-hint">
              At least 10 characters.
            </span>
          </label>

          {formError && (
            <Alert>
              {formError}
              {retryWait.notice && ` ${retryWait.notice}`}
            </Alert>
          )}
          {justCreatedSlug && (
            <Alert variant="success">Organization "{justCreatedSlug}" created.</Alert>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={createOrgMutation.isPending || retryWait.waiting}
          >
            {createOrgMutation.isPending ? "Creating…" : labelWithWait("Create organization", retryWait.remaining)}
          </button>
        </form>
      </section>
    </div>
  );
}
