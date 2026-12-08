import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "../../../lib/apiClient";
import type { AdminOrganization } from "../../../types/controlCenter";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";

const STORAGE_KEY = "zphirex-control-center-org";

interface SelectedOrganizationValue {
  organization: AdminOrganization | null;
  select: (organization: AdminOrganization | null) => void;
}

const SelectedOrganizationContext = createContext<SelectedOrganizationValue | null>(null);

function readStored(): AdminOrganization | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as AdminOrganization) : null;
  } catch {
    return null;
  }
}

/** Which organization the control center is looking at. Client state only —
 * every organization-scoped request names it explicitly, and the backend
 * confines that request to it (RLS). Kept across reloads. */
export function SelectedOrganizationProvider({ children }: { children: ReactNode }) {
  const { accessToken } = useAuth();
  const [organization, setOrganization] = useState<AdminOrganization | null>(readStored);

  const select = useCallback(
    (next: AdminOrganization | null) => {
      setOrganization(next);
      try {
        if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        else localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Storage unavailable: selection still works for this session.
      }
      if (next && accessToken) {
        // Audit trail only; a failure here never blocks the switch.
        void controlCenterApi.recordSelection(accessToken, next.id).catch(() => undefined);
      }
    },
    [accessToken],
  );

  const value = useMemo(() => ({ organization, select }), [organization, select]);
  return <SelectedOrganizationContext.Provider value={value}>{children}</SelectedOrganizationContext.Provider>;
}

export function useSelectedOrganization(): SelectedOrganizationValue {
  const value = useContext(SelectedOrganizationContext);
  if (!value) throw new Error("useSelectedOrganization needs SelectedOrganizationProvider");
  return value;
}

/** The global organization switcher: pick from the list, or type an exact
 * slug. Shows the selected organization and its slug prominently. */
export function OrganizationSelector() {
  const { accessToken } = useAuth();
  const { organization, select } = useSelectedOrganization();
  const [slug, setSlug] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);

  const directory = useQuery({
    queryKey: ["control-center", "directory", ""],
    queryFn: () => controlCenterApi.directory(accessToken as string),
    enabled: accessToken !== null,
  });

  async function selectBySlug(event: FormEvent) {
    event.preventDefault();
    const wanted = slug.trim().toLowerCase();
    if (!wanted || !accessToken) return;
    setLooking(true);
    setError(null);
    try {
      select(await controlCenterApi.bySlug(accessToken, wanted));
      setSlug("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? `No organization has the slug “${wanted}”.` : "Lookup failed.");
    } finally {
      setLooking(false);
    }
  }

  return (
    <section className="cc-org-bar" aria-label="Selected organization">
      <div className="cc-org-current">
        {organization ? (
          <>
            <span className="cc-org-label">Organization</span>
            <strong className="cc-org-name">{organization.name}</strong>
            <span className="cc-org-label">Slug</span>
            <code className="cc-org-slug">{organization.slug}</code>
            {organization.status === "SUSPENDED" && <span className="cc-pill cc-pill-orange">Suspended</span>}
          </>
        ) : (
          <span className="muted">No organization selected — choose one to see its data.</span>
        )}
      </div>
      <div className="cc-org-controls">
        <label className="cc-inline-field">
          <span className="sr-only">Choose organization</span>
          <select
            aria-label="Choose organization"
            value={organization?.id ?? ""}
            onChange={(e) => {
              const found = directory.data?.find((d) => d.organization.id === e.target.value);
              select(found ? found.organization : null);
            }}
          >
            <option value="">Select organization…</option>
            {directory.data?.map((d) => (
              <option key={d.organization.id} value={d.organization.id}>
                {d.organization.name} ({d.organization.slug})
              </option>
            ))}
          </select>
        </label>
        <form onSubmit={selectBySlug} className="cc-slug-form">
          <input
            aria-label="Organization slug"
            placeholder="exact-slug"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            disabled={looking}
          />
          <button type="submit" className="btn btn-ghost btn-sm" disabled={looking || !slug.trim()}>
            {looking ? "Finding…" : "Go"}
          </button>
        </form>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Renders its children only once an organization is selected. */
export function RequireOrganization({ children }: { children: (organization: AdminOrganization) => ReactNode }) {
  const { organization } = useSelectedOrganization();
  if (!organization) {
    return (
      <div className="empty-state">
        <p className="empty-state-title">Select an organization</p>
        <p className="empty-state-text">This page shows one organization at a time. Choose it above, or type its slug.</p>
      </div>
    );
  }
  return <>{children(organization)}</>;
}
