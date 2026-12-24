/** `terminal.agent-status` 1.0 (terminal agent hooks plan, Phase 3). */
export const REMOTE_AGENT_STATUS_CAPABILITY = "terminal.agent-status";
/** Managed remote agents only: prompt-marker scripts beside a PTY without agent hooks. */
export const REMOTE_AGENT_SHELL_INTEGRATION_CAPABILITY = "terminal.shell-integration";
export const REMOTE_AGENT_STATUS_FRAME = 180;

export interface RemoteAgentTerminalAgentHookFile {
  /** Relative path inside the integration directory; the agent rejects anything else. */
  readonly relativePath: string;
  readonly content: Uint8Array;
  readonly executable: boolean;
}

/** `PtyCreateRequest.agent_hooks` (field 30): the generated shell integration files. */
export interface RemoteAgentTerminalAgentHooks {
  readonly files: ReadonlyArray<RemoteAgentTerminalAgentHookFile>;
}

export type RemoteAgentTerminalAgentState =
  | "unknown"
  | "idle"
  | "working"
  | "needs-approval"
  | "needs-input"
  | "finished"
  | "error";

/** Agent to client, unsolicited: the reduced hook status of one PTY launch. */
export interface RemoteAgentTerminalAgentStatus {
  readonly ptyId: string;
  readonly launch: number;
  readonly revision: number;
  readonly state: string;
  /** Non-zero only on the live edge that completed this turn. */
  readonly completedTurn: number;
  readonly provider: string;
}

export type RemoteAgentTerminalAgentFrame = {
  readonly type: "terminalAgentStatus";
  readonly value: RemoteAgentTerminalAgentStatus;
};
