import { openLinkFromClick } from "~/lib/openLink";

import { agentTargetForHost } from "./RemoteAgentManagementSection.actions";
import { useRemoteAgentHosts } from "./RemoteAgentManagementSection.hosts";
import {
  useRemoteBackendAvailability,
  useRemoteBackendInstall,
} from "../remote-backend/RemoteBackendInstall.hooks";
import {
  REMOTE_BACKEND_SETUP_DOCS_URL,
  REMOTE_BACKEND_UNAVAILABLE_MESSAGE,
} from "../remote-backend/RemoteBackendInstall.logic";
import { RemoteBackendWhereBigbudRuns } from "../remote-backend/RemoteBackendWhereBigbudRuns";
import {
  RemoteBackendHostRow,
  type RemoteBackendRowAction,
} from "./RemoteBackendSettingsSection.host";
import {
  buildRemoteBackendRows,
  REMOTE_BACKEND_EXPLAINER,
  type RemoteBackendRow,
} from "./RemoteBackendSettingsSection.logic";
import { RemoteAgentNotice } from "./RemoteAgentManagementSection.host";
import { useSettingsAnchorTarget } from "./settingsAnchor";
import { SETTINGS_ANCHORS } from "./settingsAnchor.ids";
import { SettingsHostGroups } from "./SettingsHostGroups";
import { SettingsSection } from "./settingsLayout";

function Explainer() {
  return (
    <p className="p-4 text-xs text-muted-foreground">
      {REMOTE_BACKEND_EXPLAINER}{" "}
      <button
        type="button"
        className="cursor-pointer text-foreground underline underline-offset-2 hover:text-primary"
        onClick={() => openLinkFromClick(REMOTE_BACKEND_SETUP_DOCS_URL)}
      >
        Learn more
      </button>
    </p>
  );
}

/** Settings › Remote › Remote backend: per saved remote workspace host, whether bigbud runs there,
 * with Install or Open. Deep link: `/settings/remote#remote-backend`. */
export function RemoteBackendSettingsSection({ platform }: { readonly platform?: string }) {
  useSettingsAnchorTarget(SETTINGS_ANCHORS.remoteBackend);
  const availability = useRemoteBackendAvailability(platform);
  const hosts = useRemoteAgentHosts();
  const backend = useRemoteBackendInstall(availability === "available");
  const rows =
    backend.profiles.status === "ready"
      ? buildRemoteBackendRows(hosts, backend.profiles.profiles, backend.profiles.details)
      : [];
  const busyAction = (row: RemoteBackendRow): RemoteBackendRowAction | null => {
    const busy = backend.busyKey;
    if (busy === row.key) return "install";
    if (busy === `${row.key}#check`) return "check";
    return busy === `${row.key}#stop` ? "stop" : null;
  };
  // A host can disconnect mid-install into the collapsed group; keep its outcome visible on top.
  const disconnectedNotices = Object.entries(backend.notices).filter(
    ([key]) => !rows.some((row) => row.key === key && (row.host?.connected ?? true)),
  );
  const install = (row: RemoteBackendRow, enableBoot: boolean) => {
    const executionTargetId = row.host ? agentTargetForHost(row.host) : null;
    if (executionTargetId)
      void backend.install({ key: row.key, executionTargetId, hostLabel: row.label, enableBoot });
  };
  return (
    <SettingsSection id={SETTINGS_ANCHORS.remoteBackend} title="Remote backend">
      <Explainer />
      {availability !== "available" ? (
        <div className="space-y-1 border-t p-4">
          {availability === "bound-window" ? <RemoteBackendWhereBigbudRuns /> : null}
          <p className="text-sm text-muted-foreground">
            {REMOTE_BACKEND_UNAVAILABLE_MESSAGE[availability]}
          </p>
        </div>
      ) : backend.profiles.status === "loading" ? (
        <p className="border-t p-4 text-sm text-muted-foreground">Checking remote backends…</p>
      ) : backend.profiles.status === "failed" ? (
        <p role="status" className="border-t p-4 text-sm text-warning-foreground">
          {backend.profiles.message}
        </p>
      ) : rows.length === 0 ? (
        <p className="border-t p-4 text-sm text-muted-foreground">
          Add a remote workspace first, then install a remote backend on its server here.
        </p>
      ) : (
        <div className="border-t">
          {disconnectedNotices.map(([key, notice]) => (
            <div key={key} className="space-y-1 border-b p-4">
              <p className="text-sm font-medium">{notice.hostLabel}</p>
              <RemoteAgentNotice notice={notice} />
            </div>
          ))}
          <SettingsHostGroups
            items={rows}
            hostOf={(row) => row.host}
            renderConnected={(row) => (
              <RemoteBackendHostRow
                key={row.key}
                row={row}
                busyAction={busyAction(row)}
                anyBusy={backend.busyKey !== null}
                sessionResult={backend.results[row.key]}
                notice={backend.notices[row.key]}
                onInstall={(enableBoot) => install(row, enableBoot)}
                onOpen={() => {
                  if (row.profile) void backend.open(row.key, row.label, row.profile);
                }}
                onCheck={() => {
                  if (row.profile) void backend.check(`${row.key}#check`, row.profile.profileId);
                }}
                onStop={() => {
                  if (row.profile)
                    void backend.stop(`${row.key}#stop`, row.label, row.profile.profileId);
                }}
              />
            )}
          />
        </div>
      )}
    </SettingsSection>
  );
}
