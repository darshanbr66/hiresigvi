import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useToast } from "../../../shared/components/ToastContext";
import type { Setting } from "../../../types/controlCenter";
import { useAuth } from "../../auth/AuthContext";
import { controlCenterApi } from "./api";
import { OrganizationSelector, useSelectedOrganization } from "./SelectedOrganization";
import { Toggle } from "./Toggle";
import { formatDateTime, PageHeader, Pill, QueryState } from "./ui";
import { describeErrorWithWait } from "../../../lib/describeError";

/** Each switch changes the moment it is clicked: the new state shows at
 * once, is persisted (and audited) by the backend, and is put back if the
 * request fails. No confirmation dialog — every change is reversible with
 * one more click and recorded in the audit log. */
export function SettingsPage() {
  const { accessToken } = useAuth();
  const { organization } = useSelectedOrganization();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const queryKey = ["control-center", "settings", organization?.id ?? null];

  const settings = useQuery({
    queryKey,
    queryFn: () => controlCenterApi.settings(accessToken as string, organization?.id),
    enabled: accessToken !== null,
  });

  const mutation = useMutation({
    mutationFn: (setting: Setting & { next: boolean }) =>
      controlCenterApi.updateSetting(
        accessToken as string,
        setting.key,
        setting.next,
        setting.scope === "ORGANIZATION" ? setting.organization_id : null,
      ),
    onMutate: async (setting) => {
      setPendingKey(setting.key);
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<Setting[]>(queryKey);
      queryClient.setQueryData<Setting[]>(queryKey, (current) =>
        current?.map((s) => (s.key === setting.key ? { ...s, value: setting.next } : s)),
      );
      return { previous };
    },
    onError: (error, setting, context) => {
      queryClient.setQueryData(queryKey, context?.previous);
      showToast(describeErrorWithWait(error, "The change could not be saved."), "error", `${setting.label} not changed`);
    },
    onSuccess: (saved) => {
      queryClient.setQueryData<Setting[]>(queryKey, (current) => current?.map((s) => (s.key === saved.key ? saved : s)));
      showToast(`${saved.label} is now ${saved.value ? "on" : "off"}.`, "success");
    },
    onSettled: () => setPendingKey(null),
  });

  const groups: [string, Setting[]][] = [
    ["Platform-wide", settings.data?.filter((s) => s.scope === "PLATFORM") ?? []],
    [
      organization ? `Organization — ${organization.name}` : "Organization",
      settings.data?.filter((s) => s.scope === "ORGANIZATION") ?? [],
    ],
  ];

  return (
    <div className="stack-lg">
      <PageHeader
        title="Platform Settings"
        description="Switches with a real effect in the platform. Changes apply immediately and are recorded in the audit log."
      />
      <OrganizationSelector />
      <div className="cc-legend" aria-label="Switch colours">
        <Pill tone="green">On</Pill>
        <Pill tone="red">Off</Pill>
        <Pill tone="orange">Restrictive mode on</Pill>
        <Pill tone="grey">Restrictive mode off / unavailable</Pill>
        <Pill tone="blue">Saving</Pill>
      </div>
      <QueryState isPending={settings.isPending} error={settings.error} label="settings">
        {groups.map(([title, items]) => (
          <section key={title} className="card">
            <h2>{title}</h2>
            {items.length === 0 ? (
              <p className="muted">Select an organization to see its own switches.</p>
            ) : (
              <ul className="cc-setting-list">
                {items.map((setting) => (
                  <li key={setting.key} className="cc-setting">
                    <div className="cc-setting-text">
                      <strong>{setting.label}</strong>
                      <p>{setting.description}</p>
                      <p className="muted cc-setting-effect">
                        <span className="cc-setting-effect-label">Effect:</span> {setting.effect}
                      </p>
                      <p className="cc-meta">
                        Default {setting.default ? "on" : "off"}
                        {setting.is_default
                          ? " · using the default"
                          : ` · changed ${formatDateTime(setting.updated_at)}${setting.updated_by_email ? ` by ${setting.updated_by_email}` : ""}`}
                        {!setting.available && setting.unavailable_reason ? ` · ${setting.unavailable_reason}` : ""}
                      </p>
                    </div>
                    <Toggle
                      label={setting.label}
                      checked={setting.value}
                      tone={setting.tone}
                      disabled={!setting.available}
                      pending={pendingKey === setting.key}
                      onChange={(next) => mutation.mutate({ ...setting, next })}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </QueryState>
    </div>
  );
}
