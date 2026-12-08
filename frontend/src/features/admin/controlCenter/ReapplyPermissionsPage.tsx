import { EventHistory, IdentitySearch } from "./lifecycleParts";
import { OrganizationSelector, RequireOrganization } from "./SelectedOrganization";
import { PageHeader } from "./ui";

/** Who may apply again after a deletion: pending requests first, plus the
 * full grant/revoke history (who and when). Open a record to grant or
 * revoke; the backend enforces the permission at every apply step. */
export function ReapplyPermissionsPage() {
  return (
    <div className="stack-lg">
      <PageHeader
        title="Reapplication Permissions"
        description="Deleted candidates waiting for permission to apply again, and every grant and revocation."
      />
      <OrganizationSelector />
      <RequireOrganization>
        {(organization) => (
          <>
            <IdentitySearch key={`${organization.id}-pending`} organization={organization} initialPermission="PENDING" />
            <EventHistory
              organization={organization}
              title="Grants and revocations"
              eventTypes={["REAPPLY_PERMISSION_GRANTED", "REAPPLY_PERMISSION_REVOKED"]}
            />
            <EventHistory organization={organization} title="Blocked reapplication attempts" eventTypes={["REAPPLY_BLOCKED"]} />
          </>
        )}
      </RequireOrganization>
    </div>
  );
}
