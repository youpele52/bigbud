import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { SidebarRemoteAgentManualInstall } from "../sidebar/SidebarRemoteAgentManualInstall";
import { RemoteHostHeading } from "./RemoteHostName";
import { SettingsActionRow } from "./SettingsActionRow";
import type {
  RemoteAgentHostNotice,
  RemoteAgentNoticeTone,
} from "./RemoteAgentManagementSection.actions";
import {
  remoteAgentHostStatus,
  remoteAgentHostStatusLabel,
  type RemoteAgentHost,
} from "./RemoteAgentManagementSection.logic";

const NOTICE_TONE: Record<RemoteAgentNoticeTone, string> = {
  info: "text-info-foreground",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  error: "text-destructive-foreground",
};

export function RemoteAgentNotice({ notice }: { readonly notice: RemoteAgentHostNotice }) {
  return (
    <div
      role={notice.tone === "error" ? "alert" : "status"}
      className={cn("space-y-1 text-sm", NOTICE_TONE[notice.tone])}
    >
      <p>{notice.message}</p>
      {notice.details?.length ? (
        <ul className="list-disc space-y-0.5 pl-5 text-xs">
          {notice.details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export interface RemoteAgentHostRowProps {
  readonly host: RemoteAgentHost;
  readonly removed: boolean;
  readonly installed: boolean;
  readonly busyAction: string | null;
  readonly anyBusy: boolean;
  readonly notice: RemoteAgentHostNotice | undefined;
  readonly onUpdate: () => void;
  readonly onReplaceNow: () => void;
  readonly onInstall: () => void;
  readonly onRemove: () => void;
  readonly onFinishInstall: () => void;
  readonly onSwitchToAgent: () => void;
}

/** One connected saved host: its header, then one row per described action (text left, button
 * right). Actions run one at a time; nothing here opens SSH by itself. */
export function RemoteAgentHostRow(props: RemoteAgentHostRowProps) {
  const { host } = props;
  const disabled = !host.connected || props.anyBusy;
  const action = (
    key: string,
    label: string,
    description: string,
    onClick: () => void,
    busyLabel?: string,
  ): ReactNode => (
    <SettingsActionRow
      key={key}
      label={label}
      description={description}
      busy={props.busyAction === key}
      disabled={disabled}
      onClick={onClick}
      {...(busyLabel ? { busyLabel } : {})}
    />
  );
  const status = remoteAgentHostStatus(host, props.removed);
  const agentPresent = host.transport === "agent" && !props.removed;
  const canInstallOnDirect = host.transport === "direct-ssh" && host.hasConnectedOverSsh;
  const actions: ReactNode[] = [];
  if (agentPresent) {
    actions.push(
      action(
        "update",
        "Update",
        "Downloads and verifies the newest agent. It is used the next time you choose Connect new session.",
        props.onUpdate,
        "Updating…",
      ),
      action(
        "replace",
        "Replace now",
        "Activates the newest verified agent now. Older versions are removed once nothing uses them.",
        props.onReplaceNow,
        "Replacing…",
      ),
    );
  } else if (host.transport === "agent" || (canInstallOnDirect && !props.installed)) {
    actions.push(
      action(
        "install",
        "Install agent",
        "Downloads, verifies and connects the agent in ~/.bigbud/agent on this host.",
        props.onInstall,
        "Installing…",
      ),
    );
  }
  if (canInstallOnDirect && props.installed) {
    actions.push(
      action(
        "switch",
        "Use the remote agent for workspaces on this host",
        "Saves each workspace on this host with the remote agent method.",
        props.onSwitchToAgent,
        "Switching…",
      ),
    );
  }
  // SSH reachability and the saved transport do not prove there is anything to remove.
  if (!props.removed && (status.kind === "version" || (canInstallOnDirect && props.installed))) {
    actions.push(
      action(
        "remove",
        "Remove agent",
        "Deletes ~/.bigbud/agent on this host and disconnects it. Live work blocks removal.",
        props.onRemove,
        "Removing…",
      ),
    );
  }
  return (
    <div
      className={cn("border-t pb-2 first:border-t-0", !host.connected && "opacity-60")}
      data-connected={host.connected}
      data-testid="remote-agent-host"
    >
      <div className="space-y-0.5 px-4 pt-4 pb-1 sm:px-5">
        <RemoteHostHeading target={host.target} fallback={host.hostLabel} />
        <p className="text-xs text-muted-foreground">
          {host.transport === "agent" ? "Remote agent" : "Direct SSH"} ·{" "}
          {remoteAgentHostStatusLabel(status)} · {host.projects.length}{" "}
          {host.projects.length === 1 ? "workspace" : "workspaces"}
        </p>
        {host.transport === "direct-ssh" && host.connected && !host.hasConnectedOverSsh ? (
          <p className="text-xs text-muted-foreground">
            Connect over SSH first to install the agent.
          </p>
        ) : null}
      </div>
      {actions}
      {agentPresent && host.connected ? (
        <>
          {/* No description of its own: stays a left-aligned button. */}
          <div className="px-4 py-2 sm:px-5" data-testid="unlabelled-actions">
            <SidebarRemoteAgentManualInstall
              executionTargetId={host.target}
              autoOpen={false}
              onOpenChange={() => {}}
            />
          </div>
          {action(
            "finish",
            "Finish install",
            "After running the remote command on the host, choose Finish install.",
            props.onFinishInstall,
          )}
        </>
      ) : null}
      {props.notice ? (
        <div className="px-4 py-2 sm:px-5">
          <RemoteAgentNotice notice={props.notice} />
        </div>
      ) : null}
    </div>
  );
}
