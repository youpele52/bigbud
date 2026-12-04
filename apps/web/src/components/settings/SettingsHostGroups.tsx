import type { ReactNode } from "react";

import { ActivityAccordion } from "../chat/common/ActivityAccordion";
import { Button } from "../ui/button";
import type { RemoteAgentHost } from "./RemoteAgentManagementSection.logic";
import { useRemoteHostName } from "./RemoteHostName";
import { connectRemoteHost } from "./SettingsHostGroups.connect";
import { SettingsRow } from "./settingsLayout";

export function disconnectedHostsLabel(count: number): string {
  return `Show ${count} disconnected ${count === 1 ? "host" : "hosts"}`;
}

/** One compact line: the host's alias or name, `user@host` in monospace, and Connect. */
function DisconnectedHostRow({ host }: { readonly host: RemoteAgentHost }) {
  const { name, destination } = useRemoteHostName(host.target, host.hostLabel);
  return (
    <li
      className="flex items-center justify-between gap-3 border-t px-3 py-2 first:border-t-0"
      data-testid="disconnected-host"
    >
      <div className="min-w-0">
        <p className="truncate text-sm">{name}</p>
        {name !== destination ? (
          <p className="break-all font-mono text-xs text-muted-foreground">{destination}</p>
        ) : null}
      </div>
      <Button
        size="xs"
        variant="outline"
        aria-label={`Connect ${name}`}
        onClick={() => connectRemoteHost(host)}
      >
        Connect
      </Button>
    </li>
  );
}

/**
 * Host list for Settings › Remote cards: connected hosts render with their actions; disconnected
 * hosts sit in a "Disconnected hosts" row with a collapsed compact accordion (the "Alert rules" ›
 * "Edit alert rules" pattern in `ResourceAwarenessSettings`) listing each host with Connect only.
 */
export function SettingsHostGroups<T>(props: {
  readonly items: ReadonlyArray<T>;
  /** The saved host behind an item; null for items that need no connection. */
  readonly hostOf: (item: T) => RemoteAgentHost | null;
  readonly renderConnected: (item: T) => ReactNode;
}) {
  const connected = props.items.filter((item) => props.hostOf(item)?.connected ?? true);
  const disconnected = props.items
    .map(props.hostOf)
    .filter((host): host is RemoteAgentHost => host !== null && !host.connected);
  return (
    <>
      {connected.map(props.renderConnected)}
      {disconnected.length > 0 ? (
        <SettingsRow title="Disconnected hosts" description="Connect a host to manage it.">
          <ActivityAccordion
            title={disconnectedHostsLabel(disconnected.length)}
            variant="compact"
            className="mt-3"
            summaryClassName="text-sm text-foreground/80 hover:text-foreground"
            panelClassName="space-y-3 pt-4"
            data-testid="disconnected-hosts"
          >
            <ul className="overflow-hidden rounded-xl border">
              {disconnected.map((host) => (
                <DisconnectedHostRow key={host.target} host={host} />
              ))}
            </ul>
          </ActivityAccordion>
        </SettingsRow>
      ) : null}
    </>
  );
}
