import { useState } from "react";

import type { RemoteBackendDeploymentStatus } from "@bigbud/contracts/server/remoteBackendDeployment.ts";

import type { RemoteBackendNotice } from "../remote-backend/RemoteBackendInstall.logic";
import {
  REMOTE_BACKEND_INSTALL_HELPER,
  RemoteBackendBootChoice,
} from "../remote-backend/RemoteBackendInstallAction";
import {
  canStopRemoteBackend,
  REMOTE_BACKEND_STOP_DESCRIPTION,
  remoteBackendCheckDescription,
} from "../remote-backend/RemoteBackendManage.logic";
import { RemoteAgentNotice } from "./RemoteAgentManagementSection.host";
import { RemoteHostHeading } from "./RemoteHostName";
import { remoteBackendRowView, type RemoteBackendRow } from "./RemoteBackendSettingsSection.logic";
import { SettingsActionRow } from "./SettingsActionRow";

export const REMOTE_BACKEND_OPEN_DESCRIPTION =
  "Opens a window that runs on this server. Update it there in Settings › About.";

export type RemoteBackendRowAction = "install" | "check" | "stop";

export interface RemoteBackendHostRowProps {
  readonly row: RemoteBackendRow;
  /** The action of this row that is running, if any. */
  readonly busyAction: RemoteBackendRowAction | null;
  readonly anyBusy: boolean;
  readonly sessionResult: RemoteBackendDeploymentStatus | undefined;
  readonly notice: RemoteBackendNotice | undefined;
  readonly onInstall: (enableBoot: boolean) => void;
  readonly onOpen: () => void;
  readonly onCheck: () => void;
  readonly onStop: () => void;
}

/** One host: "Install remote backend on <host>?" until installed, then its state and Open. Each
 * action is a settings row (description left, button right). */
export function RemoteBackendHostRow(props: RemoteBackendHostRowProps) {
  const { row } = props;
  const view = remoteBackendRowView(row, props.sessionResult);
  const [enableBoot, setEnableBoot] = useState(false);
  const disabled = view.disabledReason !== null || props.anyBusy;
  const workspaces = row.host?.projects.length ?? 0;
  return (
    <div
      className="border-t pb-2 first:border-t-0"
      data-connected={view.connected}
      data-testid="remote-backend-host"
    >
      <div className="space-y-0.5 px-4 pt-4 pb-1 sm:px-5">
        {row.host ? (
          <RemoteHostHeading
            target={row.host.target}
            fallback={row.label}
            {...(view.kind === "install"
              ? { title: (name: string) => `Install remote backend on ${name}?` }
              : {})}
          />
        ) : (
          <p className="text-sm font-medium">{row.label}</p>
        )}
        <p className="text-xs text-muted-foreground">
          {view.status}
          {row.host
            ? ` · ${workspaces} ${workspaces === 1 ? "workspace" : "workspaces"}`
            : " · No saved workspace"}
        </p>
        {view.disabledReason ? (
          <p className="text-xs text-muted-foreground">{view.disabledReason}</p>
        ) : null}
      </div>
      {view.kind === "install" ? (
        <SettingsActionRow
          description={REMOTE_BACKEND_INSTALL_HELPER}
          label="Install"
          busyLabel="Installing…"
          busy={props.busyAction === "install"}
          disabled={disabled}
          onClick={() => props.onInstall(enableBoot)}
          detail={
            <RemoteBackendBootChoice
              checked={enableBoot}
              disabled={disabled}
              onCheckedChange={setEnableBoot}
            />
          }
        />
      ) : (
        <>
          <SettingsActionRow
            description={REMOTE_BACKEND_OPEN_DESCRIPTION}
            label="Open remote backend"
            disabled={disabled}
            onClick={props.onOpen}
          />
          <SettingsActionRow
            description={remoteBackendCheckDescription(row.details)}
            label="Check status"
            busyLabel="Checking…"
            busy={props.busyAction === "check"}
            disabled={disabled}
            onClick={props.onCheck}
          />
          <SettingsActionRow
            description={REMOTE_BACKEND_STOP_DESCRIPTION}
            label="Stop"
            busyLabel="Stopping…"
            busy={props.busyAction === "stop"}
            disabled={disabled || !canStopRemoteBackend(row.details)}
            onClick={props.onStop}
          />
        </>
      )}
      {props.notice ? (
        <div className="px-4 py-2 sm:px-5">
          <RemoteAgentNotice notice={props.notice} />
        </div>
      ) : null}
    </div>
  );
}
