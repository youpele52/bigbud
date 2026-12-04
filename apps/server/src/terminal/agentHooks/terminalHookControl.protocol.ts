export const TERMINAL_HOOK_CONTROL_MAX_LINE_BYTES = 4_096;
export const TERMINAL_HOOK_CONTROL_DEADLINE_MS = 500;
export const STRUCTURED_MARKER_GRACE_MS = 5_000;
/**
 * The greeting runs once at server startup, off every terminal path. A first launch of a newly
 * installed or rebuilt binary can spend well over the per-request deadline in OS code checks.
 */
export const TERMINAL_HOOK_CONTROL_STARTUP_DEADLINE_MS = 5_000;

export interface TerminalHookControlChild {
  readonly stdin: { write(data: string, callback: (error?: Error | null) => void): void };
  readonly stdout: AsyncIterable<Uint8Array>;
  kill(): void;
  finish?(): Promise<void>;
  onExit(listener: (error: Error) => void): () => void;
}

export type TerminalHookControlChildFactory = (
  executable: string,
  args: ReadonlyArray<string>,
) => TerminalHookControlChild;

export interface TerminalHookSnapshot {
  readonly revision: string;
  readonly status: "unknown" | "idle" | "working" | "needs-approval" | "finished" | "error";
}

export interface TerminalHookUpdate {
  readonly pane: string;
  readonly launch: string;
  readonly snapshot: TerminalHookSnapshot;
  readonly completedTurn?: string;
  readonly claudeSessionId?: string;
}

export class TerminalHookControlError extends Error {
  readonly _tag = "TerminalHookControlError";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function boundedId(value: unknown): value is string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value)) return false;
  return BigInt(value) <= 18_446_744_073_709_551_615n;
}

export function parseSnapshot(value: unknown): TerminalHookSnapshot {
  if (!isRecord(value) || !boundedId(value.revision))
    throw new TerminalHookControlError("Invalid hook snapshot");
  const statuses = ["unknown", "idle", "working", "needs-approval", "finished", "error"] as const;
  if (!statuses.includes(value.status as (typeof statuses)[number]))
    throw new TerminalHookControlError("Invalid hook status");
  return { revision: value.revision, status: value.status as TerminalHookSnapshot["status"] };
}

export function parseUpdate(value: unknown): TerminalHookUpdate | null {
  if (value === null) return null;
  if (!isRecord(value) || !boundedId(value.pane) || !boundedId(value.launch))
    throw new TerminalHookControlError("Invalid hook update identity");
  const snapshot = parseSnapshot(value.snapshot);
  if (
    value.completedTurn !== undefined &&
    value.completedTurn !== null &&
    !boundedId(value.completedTurn)
  )
    throw new TerminalHookControlError("Invalid completion turn");
  return {
    pane: value.pane,
    launch: value.launch,
    snapshot,
    ...(typeof value.completedTurn === "string" &&
    typeof value.claudeSessionId === "string" &&
    /^[a-z0-9_-]{1,128}$/iu.test(value.claudeSessionId)
      ? { claudeSessionId: value.claudeSessionId }
      : {}),
    ...(typeof value.completedTurn === "string" ? { completedTurn: value.completedTurn } : {}),
  };
}

export interface TerminalHookLifecycleBinding {
  readonly cwd?: string;
  readonly runtimeGeneration: string;
  readonly threadId: string;
  readonly terminalId: string;
  readonly isCurrent: () => boolean;
}

export interface TerminalHookShellRegistration {
  readonly socketPath: string;
  readonly token: string;
  readonly launcherBinary: string;
  readonly close: () => Promise<void>;
}

export interface TerminalHookLifecycle {
  attach(binding: TerminalHookLifecycleBinding): Promise<() => Promise<void>>;
  registerShell(binding: TerminalHookLifecycleBinding): Promise<TerminalHookShellRegistration>;
  /** Whether a live structured launch owns completion for the pane. */
  hasStructuredLaunch?(threadId: string, terminalId: string): boolean;
  close(): Promise<void>;
}
