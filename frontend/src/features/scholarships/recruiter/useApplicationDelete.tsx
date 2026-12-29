import { useConfirmedDelete } from "../../../shared/hooks/useConfirmedDelete";
import type { ScholarshipApplicationSummary } from "../../../types/scholarship";
import { deleteScholarshipApplication, purgeScholarshipApplication } from "../api";
import { MANAGE_ROLES, PURGE_ROLES } from "../format";

/**
 * Deleting a scholarship application, for the applicant list and the
 * application page: "Delete" for a recruiter, "Permanent Delete" for an Org
 * Admin, always confirmed. `label` is null for a role that can do neither.
 * UX only — the server decides who may do what, and what must be kept.
 */
export function useApplicationDelete({
  scholarshipId,
  token,
  roles,
  onDeleted,
}: {
  scholarshipId: string;
  token: string;
  roles: string[];
  onDeleted: () => void;
}) {
  const canPurge = roles.some((r) => PURGE_ROLES.includes(r));
  const canDelete = canPurge || roles.some((r) => MANAGE_ROLES.includes(r));
  const { requestDelete, ...deletion } = useConfirmedDelete({
    noun: "application",
    remove: (id) =>
      canPurge
        ? purgeScholarshipApplication(scholarshipId, id, token)
        : deleteScholarshipApplication(scholarshipId, id, token),
    onDeleted,
    wording: canPurge
      ? {
          title: (name) => `Permanently delete ${name}'s application?`,
          message:
            "This permanently deletes the application and its resume. This action cannot be undone. " +
            "The candidate's profile and other applications are kept.",
          confirmLabel: "Permanently delete",
          success: (name) => `${name}'s application was permanently deleted.`,
        }
      : {
          title: (name) => `Delete ${name}'s application?`,
          message: "Are you sure you want to delete this application? It will be removed from the applicant list.",
          confirmLabel: "Delete application",
          success: (name) => `${name}'s application was deleted.`,
        },
  });
  return {
    ...deletion,
    canPurge,
    label: canPurge ? "Permanent Delete" : canDelete ? "Delete" : null,
    requestDelete: (a: Pick<ScholarshipApplicationSummary, "id" | "full_name">) =>
      requestDelete({ id: a.id, title: a.full_name }),
  };
}
