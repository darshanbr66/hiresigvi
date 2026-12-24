import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Modal } from "../../../shared/components/Modal";
import { useToast } from "../../../shared/components/ToastContext";
import type { AdminOrganization, LegacyCandidate, LegacyEligibility } from "../../../types/controlCenter";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";
import { EventHistory, IdentityDialog, lifecycleKey, PermissionPill } from "./lifecycleParts";
import { OrganizationSelector, RequireOrganization } from "./SelectedOrganization";
import { formatDateTime, PageHeader, Pill, QueryState, type PillTone } from "./ui";
import { describeErrorWithWait } from "../../../lib/describeError";

const ELIGIBILITY: Record<LegacyEligibility, { tone: PillTone; label: string; hint: string }> = {
  eligible: { tone: "blue", label: "Eligible", hint: "Can be granted a return." },
  recovered: {
    tone: "green",
    label: "Returned",
    hint: "Applied again with permission; their new profile is live.",
  },
  live_profile_exists: {
    tone: "grey",
    label: "Live profile exists",
    hint: "Another live profile already uses this email address.",
  },
};

type Action = { kind: "grant" | "revoke"; candidate: LegacyCandidate };

/** Profiles archived by the earlier soft-delete. A platform administrator can
 * let the person apply again: they verify the same email through the normal
 * apply flow and get a new profile. The archived profile is never restored
 * and nothing is deleted here. */
export function LegacyRecoveryPage() {
  return (
    <div className="stack-lg">
      <PageHeader
        title="Legacy Candidate Recovery"
        description="Candidates archived by the earlier soft-delete. Their records are kept; grant a return to let them apply again as a new profile."
      />
      <OrganizationSelector />
      <RequireOrganization>
        {(organization) => (
          <>
            <LegacyCandidates key={organization.id} organization={organization} />
            <EventHistory
              organization={organization}
              title="Grants and revocations"
              eventTypes={["REAPPLY_PERMISSION_GRANTED", "REAPPLY_PERMISSION_REVOKED"]}
            />
          </>
        )}
      </RequireOrganization>
    </div>
  );
}

function LegacyCandidates({ organization }: { organization: AdminOrganization }) {
  const { accessToken } = useAuth();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [pending, setPending] = useState<Action | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);

  const legacy = useQuery({
    queryKey: lifecycleKey(organization.id, "legacy-candidates"),
    queryFn: () => controlCenterApi.legacyCandidates(accessToken as string, organization.id),
    enabled: accessToken !== null,
  });

  const change = useMutation({
    mutationFn: ({ kind, candidate }: Action) =>
      kind === "grant"
        ? controlCenterApi.legacyGrant(accessToken as string, organization.id, candidate.candidate_id)
        : controlCenterApi.legacyRevoke(accessToken as string, organization.id, candidate.candidate_id),
    onSuccess: (result, { kind }) => {
      showToast(
        result.changed
          ? kind === "grant"
            ? "Reapply permission granted."
            : "Reapply permission revoked."
          : "Nothing changed — it was already in that state.",
        result.changed ? "success" : "info",
      );
      setPending(null);
      void queryClient.invalidateQueries({ queryKey: lifecycleKey(organization.id) });
    },
    onError: (error) => showToast(describeErrorWithWait(error, "The change could not be made."), "error"),
  });

  return (
    <section className="card">
      <h2>Archived candidates</h2>
      <QueryState isPending={legacy.isPending} error={legacy.error} label="legacy candidates">
        {legacy.data &&
          (legacy.data.length === 0 ? (
            <p className="muted">No archived candidates in this organization.</p>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Candidate</th>
                    <th>Archived</th>
                    <th>Applications</th>
                    <th>Reapply permission</th>
                    <th>Recovery</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {legacy.data.map((candidate) => {
                    const eligibility = ELIGIBILITY[candidate.eligibility];
                    const granted = candidate.reapply_permission === "GRANTED";
                    return (
                      <tr key={candidate.candidate_id}>
                        <td>
                          <div>{candidate.full_name}</div>
                          <code className="cc-meta">{candidate.candidate_id}</code>
                        </td>
                        <td>{formatDateTime(candidate.deleted_at)}</td>
                        <td>{candidate.application_count}</td>
                        <td>
                          <PermissionPill permission={candidate.reapply_permission} />
                        </td>
                        <td title={eligibility.hint}>
                          <Pill tone={eligibility.tone}>{eligibility.label}</Pill>
                        </td>
                        <td>
                          <span className="btn-group">
                            {candidate.eligibility === "eligible" && !granted && (
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => setPending({ kind: "grant", candidate })}
                              >
                                Grant reapplication
                              </button>
                            )}
                            {granted && candidate.eligibility !== "recovered" && (
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => setPending({ kind: "revoke", candidate })}
                              >
                                Revoke
                              </button>
                            )}
                            {candidate.identity && (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => setHistoryId(candidate.identity?.id ?? null)}
                              >
                                History
                              </button>
                            )}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
      </QueryState>

      {pending && (
        <Modal
          title={pending.kind === "grant" ? "Grant reapplication" : "Revoke reapplication"}
          onClose={() => setPending(null)}
        >
          <div className="stack-sm">
            {pending.kind === "grant" ? (
              <p>
                Let <strong>{pending.candidate.full_name}</strong> apply again once. They verify the same email
                address on the careers site and get a new profile. The archived profile and its{" "}
                {pending.candidate.application_count} application(s) are kept unchanged.
              </p>
            ) : (
              <p>
                Withdraw the unused permission for <strong>{pending.candidate.full_name}</strong>. They will be
                refused again, even with a code requested earlier.
              </p>
            )}
            <p className="cc-meta">Recorded in the lifecycle history and the platform audit log.</p>
            <div className="btn-group">
              <button
                type="button"
                className={pending.kind === "grant" ? "btn btn-primary" : "btn btn-danger"}
                disabled={change.isPending}
                onClick={() => change.mutate(pending)}
              >
                {change.isPending ? "Saving…" : pending.kind === "grant" ? "Grant" : "Revoke"}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setPending(null)}>
                Cancel
              </button>
            </div>
          </div>
        </Modal>
      )}
      {historyId && (
        <IdentityDialog organization={organization} identityId={historyId} onClose={() => setHistoryId(null)} />
      )}
    </section>
  );
}
