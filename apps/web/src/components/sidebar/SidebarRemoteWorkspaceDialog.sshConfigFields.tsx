import { Button } from "../ui/button";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { RefreshIconButton } from "../ui/RefreshIconButton";
import type {
  RemoteWorkspaceDraft,
  UpdateRemoteWorkspaceDraft,
} from "./Sidebar.remoteWorkspaces.logic";
import { SshConfigInheritedField } from "./SidebarRemoteWorkspaceDialog.inheritedInput";
import {
  FieldError,
  type RemoteWorkspaceFieldErrors,
} from "./SidebarRemoteWorkspaceDialog.options";
import type { SshConfigInheritedValues } from "./SidebarRemoteWorkspaceDialog.sshConfigInherited";
import type { SshConfigHostsState } from "./SidebarRemoteWorkspaceDialog.sshConfigHosts";
import { SshConfigHostPicker } from "./SidebarRemoteWorkspaceDialog.sshConfigPicker";

interface SshConfigFieldsProps {
  draft: RemoteWorkspaceDraft;
  fieldErrors: RemoteWorkspaceFieldErrors;
  hosts: SshConfigHostsState & { readonly refresh: () => void };
  onFieldChange: UpdateRemoteWorkspaceDraft;
  /** Chooses an alias; also prefills Display name (`useSshConfigHostSelection`). */
  onSelectHost: (alias: string) => void;
  onUseManual: () => void;
}

export function SidebarRemoteWorkspaceSshConfigHostField({
  draft,
  fieldErrors,
  hosts,
  onSelectHost,
  onUseManual,
}: Omit<SshConfigFieldsProps, "onFieldChange">) {
  const result = hosts.status === "ready" ? hosts.result : null;
  const selected = draft.host.trim();
  const selectedIsKnown = result?.hosts.some((host) => host.alias === selected) ?? false;
  const sourceIssues = result?.sources.filter(
    (source) => source.status === "error" || source.status === "skipped",
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">SSH host</span>
        <RefreshIconButton
          label="Reload SSH config"
          busy={hosts.status === "loading"}
          onClick={hosts.refresh}
        />
      </div>

      {hosts.status === "loading" || hosts.status === "idle" ? (
        <p className="text-muted-foreground text-xs">Reading SSH config…</p>
      ) : null}
      {hosts.status === "error" ? (
        <Alert variant="error" className="text-xs leading-4">
          <AlertDescription>{hosts.message}</AlertDescription>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={hosts.refresh}>
              Retry
            </Button>
            <Button variant="outline" size="xs" onClick={onUseManual}>
              Enter manually
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {result && result.hosts.length === 0 ? (
        <Alert variant="info" role="status" className="text-xs leading-4">
          <AlertDescription>
            No hosts found in the SSH config on {result.machineName}.
          </AlertDescription>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={onUseManual}>
              Enter manually
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {result && result.hosts.length > 0 ? (
        <SshConfigHostPicker
          hosts={result.hosts}
          selected={selected}
          invalid={Boolean(fieldErrors.host)}
          onSelect={onSelectHost}
        />
      ) : null}
      {result ? (
        <p className="text-muted-foreground text-xs leading-4">
          Read from the SSH config on {result.machineName}. bigbud saves only the host name locally,
          so later config changes still apply.
        </p>
      ) : null}
      {sourceIssues && sourceIssues.length > 0 ? (
        <ul className="space-y-0.5 text-amber-700 text-xs leading-4 dark:text-amber-300">
          {sourceIssues.map((source) => (
            <li key={`${source.path}:${source.message ?? source.status}`}>
              {source.path}: {source.message ?? source.status}
            </li>
          ))}
        </ul>
      ) : null}
      {selected && result && !selectedIsKnown ? (
        <p className="text-amber-700 text-xs leading-4 dark:text-amber-300">
          {selected} isn't in the SSH config; bigbud will still pass it to ssh.
        </p>
      ) : null}
      <FieldError message={fieldErrors.host} />
    </div>
  );
}

/** Username and port for an SSH config host, showing the config's values until overridden. */
export function SidebarRemoteWorkspaceSshConfigConnectionFields({
  draft,
  fieldErrors,
  inherited,
  onFieldChange,
}: Pick<SshConfigFieldsProps, "draft" | "fieldErrors" | "onFieldChange"> & {
  inherited: SshConfigInheritedValues;
}) {
  const host = draft.host.trim();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <SshConfigInheritedField
        key={`username:${host}`}
        id="remote-workspace-config-username"
        label="Username"
        inheritedLabel="Username (from User)"
        value={draft.username}
        inherited={inherited.username}
        onChange={(value) => onFieldChange("username", value)}
      />
      <SshConfigInheritedField
        key={`port:${host}`}
        id="remote-workspace-config-port"
        label="Port"
        inheritedLabel="Port (from Port)"
        className="max-w-48"
        inputMode="numeric"
        value={draft.port}
        inherited={inherited.port}
        error={fieldErrors.port}
        onChange={(value) => onFieldChange("port", value)}
      />
    </div>
  );
}
