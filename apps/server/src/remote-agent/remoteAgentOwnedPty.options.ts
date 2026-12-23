import type { PtySpawnInput } from "../terminal/Services/PTY.ts";
import type { RemoteAgentControl } from "./remoteAgentControl.ts";
import type { ShellHostScope } from "@bigbud/contracts/workspace/terminalShell.ts";
import type { RemoteAgentPtyCreateDefaults } from "./remoteAgentPtyClient.lifecycle.ts";
import type { RemoteAgentCommandLaunch } from "./remoteAgentTerminalLaunch.ts";

export interface OwnedRemoteAgentPtyOptions {
  /** Dedicated terminal-only lease. Never inherit a default full-agent binding. */
  readonly terminalHelper?: {
    readonly signal: AbortSignal;
    readonly reconnect: (
      owner: import("./remoteAgentOwners.ts").RemoteAgentOwner,
      signal: AbortSignal,
    ) => Promise<import("./remoteAgentConnection.ts").RemoteAgentConnection>;
  };
  /** Local supervisor callers share durable ownership without resolving an SSH control endpoint. */
  readonly openControl?: (target: string) => Promise<Pick<RemoteAgentControl, "registry">>;
  readonly resolveShellHost?: (target: string) => ShellHostScope;
  /**
   * Protocol 1.9 create defaults (`lifecycle_managed`, `activity_source`, `local_launch`, ...).
   * `PtySpawnInput.hostLifecycle` overrides them per spawn; each is sent only when advertised.
   */
  readonly hostLifecycle?: RemoteAgentPtyCreateDefaults;
  /** The full spawn environment, used only when the create carries `local_launch` (S6). */
  readonly localLaunchEnvironment?: (
    input: PtySpawnInput,
  ) => ReadonlyArray<{ readonly name: string; readonly value: string }>;
  /** A profile-less command for a `local_launch` create (Direct SSH in the local host, M7). */
  readonly commandLaunch?: (input: PtySpawnInput) => RemoteAgentCommandLaunch | undefined;
  /** Remote-agent PTYs expose their host's policy, scoped quit and events (never the local host). */
  readonly remoteHostControls?: boolean;
  /** Protocol 1.10 X2 inventory identity for this pane. */
  readonly paneIdentity?: (input: PtySpawnInput) => {
    readonly threadId: string;
    readonly paneId: string;
    readonly kind: "local" | "managed-ssh";
  };
}
