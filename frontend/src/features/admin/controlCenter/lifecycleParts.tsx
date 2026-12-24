import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { describeErrorWithWait } from "../../../lib/describeError";
import { MetricCard } from "../../../shared/components/MetricCard";
import { Modal } from "../../../shared/components/Modal";
import { Pagination } from "../../../shared/components/Pagination";
import { useToast } from "../../../shared/components/ToastContext";
import type {
  AdminOrganization,
  LifecycleEvent,
  LifecycleSearch,
  LifecycleTotals,
  ReapplyPermission,
} from "../../../types/controlCenter";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";
import {
  dayBound,
  formatDateTime,
  humanize,
  PERMISSION_LABEL,
  PERMISSION_TONE,
  Pill,
  QueryState,
} from "./ui";

export const PAGE_SIZE = 25;

export function lifecycleKey(organizationId: string, ...rest: unknown[]) {
  return ["control-center", "lifecycle", organizationId, ...rest];
}

export function LifecycleTotalsCards({ totals }: { totals: LifecycleTotals }) {
  return (
    <div className="cc-metrics">
      <MetricCard label="Applications submitted" value={totals.total_applications} icon="applications" tone="brand" />
      <MetricCard label="Deletion events" value={totals.total_deletions} icon="trash" tone="danger" />
      <MetricCard label="Reapplications" value={totals.total_reapplications} icon="activities" tone="info" />
      <MetricCard
        label="Reapply permissions granted"
        value={totals.total_reapply_permissions_granted}
        icon="check"
        tone="success"
      />
      <MetricCard label="Lifecycle records" value={totals.identities} icon="candidates" context="one per person" />
      <MetricCard
        label="Blocked from reapplying"
        value={totals.reapply_blocked}
        icon="lock"
        tone="warn"
        context="deleted, awaiting permission"
      />
    </div>
  );
}

export function PermissionPill({ permission }: { permission: ReapplyPermission | string }) {
  return <Pill tone={PERMISSION_TONE[permission] ?? "grey"}>{PERMISSION_LABEL[permission] ?? permission}</Pill>;
}

interface Filters {
  query: string;
  email: string;
  phone: string;
  permission: "" | ReapplyPermission;
  deletedOnly: boolean;
  from: string;
  to: string;
}

const EMPTY: Filters = { query: "", email: "", phone: "", permission: "", deletedOnly: false, from: "", to: "" };

/** Searchable lifecycle records. Email/mobile are sent in a POST body and
 * matched by fingerprint — exact, never stored or shown back. */
export function IdentitySearch({
  organization,
  initialPermission = "",
}: {
  organization: AdminOrganization;
  initialPermission?: "" | ReapplyPermission;
}) {
  const { accessToken } = useAuth();
  const [draft, setDraft] = useState<Filters>({ ...EMPTY, permission: initialPermission });
  const [filters, setFilters] = useState<Filters>({ ...EMPTY, permission: initialPermission });
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);

  const search: LifecycleSearch = {
    query: filters.query || undefined,
    email: filters.email || undefined,
    phone: filters.phone || undefined,
    permission: filters.permission || undefined,
    deleted_only: filters.deletedOnly,
    date_from: dayBound(filters.from),
    date_to: dayBound(filters.to, true),
    offset: (page - 1) * PAGE_SIZE,
    limit: PAGE_SIZE,
  };
  const results = useQuery({
    queryKey: lifecycleKey(organization.id, "identities", search),
    queryFn: () => controlCenterApi.searchIdentities(accessToken as string, organization.id, search),
    enabled: accessToken !== null,
    placeholderData: (previous) => previous,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setFilters(draft);
  }

  return (
    <section className="card">
      <h2>Lifecycle records</h2>
      <form className="cc-filters" onSubmit={submit}>
        <input
          aria-label="Reference"
          placeholder="Reference (LC-…)"
          value={draft.query}
          onChange={(e) => setDraft({ ...draft, query: e.target.value })}
        />
        <input
          aria-label="Exact email"
          type="email"
          placeholder="Exact email (matched privately)"
          value={draft.email}
          onChange={(e) => setDraft({ ...draft, email: e.target.value })}
        />
        <input
          aria-label="Exact mobile number"
          placeholder="Mobile number"
          value={draft.phone}
          onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
        />
        <select
          aria-label="Permission"
          value={draft.permission}
          onChange={(e) => setDraft({ ...draft, permission: e.target.value as Filters["permission"] })}
        >
          <option value="">Any permission</option>
          {(["NONE", "PENDING", "GRANTED", "REVOKED", "USED"] as const).map((p) => (
            <option key={p} value={p}>
              {PERMISSION_LABEL[p]}
            </option>
          ))}
        </select>
        <label className="cc-check">
          <input
            type="checkbox"
            checked={draft.deletedOnly}
            onChange={(e) => setDraft({ ...draft, deletedOnly: e.target.checked })}
          />
          Deleted at least once
        </label>
        <label className="cc-inline-field">
          From
          <input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        </label>
        <label className="cc-inline-field">
          To
          <input type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        </label>
        <button type="submit" className="btn btn-primary btn-sm">
          Search
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setDraft({ ...EMPTY, permission: initialPermission });
            setFilters({ ...EMPTY, permission: initialPermission });
            setPage(1);
          }}
        >
          Clear
        </button>
      </form>
      <QueryState isPending={results.isPending} error={results.error} label="lifecycle records">
        {results.data && results.data.items.length === 0 ? (
          <p className="muted">No lifecycle records match.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Reference</th>
                  <th>Profile</th>
                  <th>Applications</th>
                  <th>Deletions</th>
                  <th>Reapplications</th>
                  <th>Grants</th>
                  <th>Permission</th>
                  <th>Last event</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {results.data?.items.map((identity) => (
                  <tr key={identity.id}>
                    <td>
                      <code>{identity.reference}</code>
                      <div className="cc-meta">fp {identity.fingerprint_prefix}…</div>
                    </td>
                    <td>{identity.profile_exists ? <Pill tone="green">Live</Pill> : <Pill tone="grey">Deleted</Pill>}</td>
                    <td>{identity.total_applications}</td>
                    <td>{identity.total_deletions}</td>
                    <td>{identity.total_reapplications}</td>
                    <td>{identity.total_reapply_permissions_granted}</td>
                    <td>
                      <PermissionPill permission={identity.reapply_permission} />
                    </td>
                    <td>{formatDateTime(identity.last_event_at)}</td>
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setOpenId(identity.id)}
                        aria-label={`Open ${identity.reference}`}
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {results.data && (
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={results.data.total}
            onPageChange={setPage}
            noun="records"
            disabled={results.isFetching}
          />
        )}
      </QueryState>
      {openId && <IdentityDialog organization={organization} identityId={openId} onClose={() => setOpenId(null)} />}
    </section>
  );
}

/** One person's lifecycle: counters, permission (grant/revoke) and the
 * full append-only history. */
export function IdentityDialog({
  organization,
  identityId,
  onClose,
}: {
  organization: AdminOrganization;
  identityId: string;
  onClose: () => void;
}) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const detail = useQuery({
    queryKey: lifecycleKey(organization.id, "identity", identityId),
    queryFn: () => controlCenterApi.identity(accessToken as string, organization.id, identityId),
    enabled: accessToken !== null,
  });

  const change = useMutation({
    mutationFn: (action: "grant" | "revoke") =>
      action === "grant"
        ? controlCenterApi.grant(accessToken as string, organization.id, identityId)
        : controlCenterApi.revoke(accessToken as string, organization.id, identityId),
    onSuccess: (result, action) => {
      showToast(
        result.changed
          ? action === "grant"
            ? "Reapply permission granted."
            : "Reapply permission revoked."
          : "Nothing changed — it was already in that state.",
        result.changed ? "success" : "info",
      );
      void queryClient.invalidateQueries({ queryKey: lifecycleKey(organization.id) });
    },
    onError: (error) => showToast(describeErrorWithWait(error, "The change could not be made."), "error"),
  });

  const identity = detail.data?.identity;
  return (
    <Modal title={identity ? `Lifecycle ${identity.reference}` : "Lifecycle record"} onClose={onClose} wide>
      <QueryState isPending={detail.isPending} error={detail.error} label="the lifecycle record">
        {identity && detail.data && (
          <div className="stack-sm">
            <p className="muted">
              A pseudonymous record: it holds no name, email or mobile number. {identity.profile_exists
                ? "The candidate's profile currently exists."
                : identity.legacy_candidate_id
                  ? "The candidate's earlier profile is archived (legacy soft-delete) and kept unchanged."
                  : "The candidate's profile was permanently deleted."}
            </p>
            <div className="cc-counter-row">
              <Counter label="Applications" value={identity.total_applications} />
              <Counter label="Deletions" value={identity.total_deletions} />
              <Counter label="Reapplications" value={identity.total_reapplications} />
              <Counter label="Grants" value={identity.total_reapply_permissions_granted} />
            </div>
            <div className="cc-permission-row">
              <span>
                Reapply permission: <PermissionPill permission={identity.reapply_permission} />
              </span>
              <span className="btn-group">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={change.isPending || identity.reapply_permission === "GRANTED"}
                  onClick={() => change.mutate("grant")}
                >
                  Grant permission
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={change.isPending || identity.reapply_permission !== "GRANTED"}
                  onClick={() => change.mutate("revoke")}
                >
                  Revoke
                </button>
              </span>
            </div>
            {identity.profile_exists && (
              <p className="cc-meta">
                Granting for a live profile lifts the reapply window once and needs the “Developer
                reapplication override” switch.
              </p>
            )}
            <h3>History</h3>
            <EventsTable events={detail.data.events} showReference={false} />
          </div>
        )}
      </QueryState>
    </Modal>
  );
}

function Counter({ label, value }: { label: string; value: number }) {
  return (
    <div className="cc-counter">
      <span className="cc-counter-value">{value}</span>
      <span className="cc-counter-label">{label}</span>
    </div>
  );
}

function describeDetails(details: Record<string, unknown>): string {
  return Object.entries(details)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${humanize(k)}: ${String(v)}`)
    .join(" · ");
}

export function EventsTable({ events, showReference = true }: { events: LifecycleEvent[]; showReference?: boolean }) {
  if (events.length === 0) return <p className="muted">No events.</p>;
  return (
    <div className="table-scroll">
      <table className="data-table">
        <thead>
          <tr>
            <th>When</th>
            {showReference && <th>Reference</th>}
            <th>Event</th>
            <th>Actor</th>
            <th>Outcome</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id}>
              <td>{formatDateTime(event.occurred_at)}</td>
              {showReference && <td>{event.reference ? <code>{event.reference}</code> : "—"}</td>}
              <td>{humanize(event.event_type)}</td>
              <td>
                {humanize(event.actor_type)}
                {event.actor_email && <div className="cc-meta">{event.actor_email}</div>}
              </td>
              <td>{event.outcome === "SUCCESS" ? <Pill tone="green">Success</Pill> : <Pill tone="red">Failure</Pill>}</td>
              <td className="cc-meta">{describeDetails(event.details) || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Paged event history, filtered by event type / outcome / dates. */
export function EventHistory({
  organization,
  title,
  eventTypes = [],
  outcome,
}: {
  organization: AdminOrganization;
  title: string;
  eventTypes?: string[];
  outcome?: "SUCCESS" | "FAILURE";
}) {
  const { accessToken } = useAuth();
  const [page, setPage] = useState(1);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const params = {
    event_type: eventTypes,
    outcome,
    date_from: dayBound(from),
    date_to: dayBound(to, true),
    offset: (page - 1) * PAGE_SIZE,
    limit: PAGE_SIZE,
  };
  const events = useQuery({
    queryKey: lifecycleKey(organization.id, "events", params),
    queryFn: () => controlCenterApi.events(accessToken as string, organization.id, params),
    enabled: accessToken !== null,
    placeholderData: (previous) => previous,
  });
  return (
    <section className="card">
      <div className="cc-section-head">
        <h2>{title}</h2>
        <div className="cc-filters">
          <label className="cc-inline-field">
            From
            <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
          </label>
          <label className="cc-inline-field">
            To
            <input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
          </label>
        </div>
      </div>
      <QueryState isPending={events.isPending} error={events.error} label={title.toLowerCase()}>
        {events.data && (
          <>
            <EventsTable events={events.data.items} />
            <Pagination
              page={page}
              pageSize={PAGE_SIZE}
              total={events.data.total}
              onPageChange={setPage}
              noun="events"
              disabled={events.isFetching}
            />
          </>
        )}
      </QueryState>
    </section>
  );
}
