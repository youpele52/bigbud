import * as Schema from "effect/Schema";
import {
  ExecutionTargetId,
  LOCAL_EXECUTION_TARGET_ID,
  TrimmedNonEmptyString,
} from "../core/baseSchemas";
import { closedRecord } from "../core/closedSchemas";
import { DEFAULT_TERMINAL_ID } from "../constants/terminal.constant";
import { SshErrorInfo } from "../server/server.sshErrorDetails";
import { ProviderKind } from "../orchestration/orchestration.provider";
import { TerminalWslIdentity } from "./terminal.wsl";
import { TerminalAgentIdentity } from "./terminal.agentIdentity";
import { ShellLaunchIdentity, ShellSelection, ShellUnconfirmedLaunch } from "./terminalShell";
import {
  TerminalEndedReason,
  TerminalEvictTarget,
  TerminalLimitError,
  TerminalScreenSource,
} from "./terminal.limit";
import * as Effect from "effect/Effect";

export { DEFAULT_TERMINAL_ID, LOCAL_EXECUTION_TARGET_ID };

const TrimmedNonEmptyStringSchema = TrimmedNonEmptyString;
const TerminalColsSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(
  Schema.isLessThanOrEqualTo(1000),
);
const TerminalRowsSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(
  Schema.isLessThanOrEqualTo(500),
);
const TerminalIdSchema = TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(128));
const TerminalEnvKeySchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/),
).check(Schema.isMaxLength(128));
const TerminalEnvValueSchema = Schema.String.check(Schema.isMaxLength(8_192));
const TerminalEnvSchema = closedRecord(TerminalEnvKeySchema, TerminalEnvValueSchema).check(
  Schema.isMaxProperties(128),
);

const TerminalIdWithDefaultSchema = TerminalIdSchema.pipe(
  Schema.withDecodingDefault(Effect.sync(() => DEFAULT_TERMINAL_ID)),
);

export const TerminalThreadInput = Schema.Struct({
  threadId: TrimmedNonEmptyStringSchema,
});
export type TerminalThreadInput = typeof TerminalThreadInput.Type;

const TerminalSessionInput = Schema.Struct({
  ...TerminalThreadInput.fields,
  terminalId: TerminalIdWithDefaultSchema,
});
export type TerminalSessionInput = Schema.Codec.Encoded<typeof TerminalSessionInput>;

export const TerminalOpenInput = Schema.Struct({
  ...TerminalSessionInput.fields,
  executionTargetId: Schema.optional(ExecutionTargetId),
  shellSelection: Schema.optional(ShellSelection),
  cwd: TrimmedNonEmptyStringSchema,
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyStringSchema)),
  cols: Schema.optional(TerminalColsSchema),
  rows: Schema.optional(TerminalRowsSchema),
  env: Schema.optional(TerminalEnvSchema),
  /** Reattach only: never spawn. Older servers ignore it (excess keys are stripped). */
  attachOnly: Schema.optional(Schema.Boolean),
  /** At the live limit, close this pane first; the host re-checks it is still a candidate. */
  evict: Schema.optional(TerminalEvictTarget),
});
export type TerminalOpenInput = Schema.Codec.Encoded<typeof TerminalOpenInput>;

/** Largest `terminal.write` payload, in UTF-16 code units; clients chunk larger input. */
export const TERMINAL_WRITE_MAX_CODE_UNITS = 65_536;

export const TerminalWriteInput = Schema.Struct({
  ...TerminalSessionInput.fields,
  expectedGeneration: Schema.optional(TrimmedNonEmptyStringSchema),
  data: Schema.String.check(Schema.isNonEmpty()).check(
    Schema.isMaxLength(TERMINAL_WRITE_MAX_CODE_UNITS),
  ),
});
export type TerminalWriteInput = Schema.Codec.Encoded<typeof TerminalWriteInput>;

export const TerminalResizeInput = Schema.Struct({
  ...TerminalSessionInput.fields,
  cols: TerminalColsSchema,
  rows: TerminalRowsSchema,
});
export type TerminalResizeInput = Schema.Codec.Encoded<typeof TerminalResizeInput>;

export const TerminalClearInput = TerminalSessionInput;
export type TerminalClearInput = Schema.Codec.Encoded<typeof TerminalClearInput>;

export const TerminalSnapshotInput = TerminalSessionInput;
export type TerminalSnapshotInput = Schema.Codec.Encoded<typeof TerminalSnapshotInput>;

export const TerminalRestartInput = Schema.Struct({
  ...TerminalSessionInput.fields,
  expectedGeneration: Schema.optional(TrimmedNonEmptyStringSchema),
  operationId: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(128))),
  executionTargetId: Schema.optional(ExecutionTargetId),
  shellSelection: Schema.optional(ShellSelection),
  cwd: TrimmedNonEmptyStringSchema,
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyStringSchema)),
  cols: TerminalColsSchema,
  rows: TerminalRowsSchema,
  env: Schema.optional(TerminalEnvSchema),
});
export type TerminalRestartInput = Schema.Codec.Encoded<typeof TerminalRestartInput>;

export const TerminalCloseInput = Schema.Struct({
  ...TerminalThreadInput.fields,
  terminalId: Schema.optional(TerminalIdSchema),
  deleteHistory: Schema.optional(Schema.Boolean),
  expectedGeneration: Schema.optional(TrimmedNonEmptyStringSchema),
  onlyIfNotRunning: Schema.optional(Schema.Boolean),
  /** Pane target for an unbound close; a live session's own target stays authoritative. */
  executionTargetId: Schema.optional(ExecutionTargetId),
});
export type TerminalCloseInput = typeof TerminalCloseInput.Type;

export const TerminalSessionStatus = Schema.Literals(["starting", "running", "exited", "error"]);
export type TerminalSessionStatus = typeof TerminalSessionStatus.Type;

export const TerminalDropPathMode = Schema.Literals(["posix", "powershell", "cmd", "wsl", "msys"]);
export type TerminalDropPathMode = typeof TerminalDropPathMode.Type;

/** Input/cursor modes a baseline-less view must re-assert; never screen content. */
export const TerminalLiveModes = Schema.Struct({
  sequence: Schema.String.check(Schema.isMaxLength(512)),
  alternateScreen: Schema.Boolean,
});
export type TerminalLiveModes = typeof TerminalLiveModes.Type;

export const TerminalTransportFailureCategory = Schema.Literals([
  "authentication",
  "host-key",
  "network",
  "agent-unavailable",
]);
export type TerminalTransportFailureCategory = typeof TerminalTransportFailureCategory.Type;

/** Observed terminal transport after a shell opened; never a requested/preferred mode. */
export const TerminalTransportOutcome = Schema.Union([
  Schema.Struct({
    actualTransport: Schema.Literal("agent"),
    attemptedAgent: Schema.Literal(true),
    failureCategory: Schema.optional(TerminalTransportFailureCategory),
  }),
  Schema.Struct({
    actualTransport: Schema.Literal("direct-ssh"),
    attemptedAgent: Schema.Literal(false),
    failureCategory: Schema.optional(TerminalTransportFailureCategory),
  }),
  Schema.Struct({
    actualTransport: Schema.Literal("direct-ssh"),
    attemptedAgent: Schema.Literal(true),
    failureCategory: TerminalTransportFailureCategory,
  }),
]);
export type TerminalTransportOutcome = typeof TerminalTransportOutcome.Type;

export const TerminalRecoveryReplacement = Schema.Struct({
  originalTerminalId: TrimmedNonEmptyStringSchema,
  reason: Schema.Literal("unsafe-reattach"),
});
export type TerminalRecoveryReplacement = typeof TerminalRecoveryReplacement.Type;

export const TerminalSessionSnapshot = Schema.Struct({
  /** The server mounted a distinct fresh shell after typed unsafe reattachment. */
  recoveryReplacement: Schema.optional(TerminalRecoveryReplacement),
  // Transport is reported only after shell open succeeds; older servers omit it.
  transportOutcome: Schema.optional(TerminalTransportOutcome),
  // Missing in older snapshots: never infer historical identity from current preferences.
  shellLaunchIdentity: Schema.optional(ShellLaunchIdentity),
  // Requested profile is not actual identity, even when the transport reports a live PID.
  shellUnconfirmedLaunch: Schema.optional(ShellUnconfirmedLaunch),
  wslIdentity: Schema.optional(TerminalWslIdentity),
  threadId: Schema.String.check(Schema.isNonEmpty()),
  terminalId: Schema.String.check(Schema.isNonEmpty()),
  executionTargetId: Schema.optional(ExecutionTargetId),
  dropPathMode: TerminalDropPathMode,
  cwd: Schema.String.check(Schema.isNonEmpty()),
  worktreePath: Schema.NullOr(TrimmedNonEmptyStringSchema),
  status: TerminalSessionStatus,
  pid: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
  activeAgentProvider: Schema.optional(Schema.NullOr(ProviderKind)),
  activeAgent: Schema.optional(Schema.NullOr(TerminalAgentIdentity)),
  runtimeGeneration: Schema.optional(Schema.String),
  // Explicit launch overrides only, not the inherited process environment or live shell state.
  runtimeEnv: Schema.optional(TerminalEnvSchema),
  directoryFallback: Schema.optional(
    Schema.Struct({ requestedCwd: Schema.String, reason: Schema.String }),
  ),
  history: Schema.String,
  // No safe replay baseline remains; never interpret a truncated suffix as screen state.
  historyTruncated: Schema.optional(Schema.Boolean),
  // An attached surviving process has no baseline at its persisted output cut.
  historyUnavailable: Schema.optional(Schema.Boolean),
  // The history is a rolling tail cut at a line boundary, with SGR and modes re-asserted first.
  // Replayable, but not a full baseline: earlier output and other screen state are missing.
  historyTrimmed: Schema.optional(Schema.Boolean),
  // Present only without a baseline: lets a view reattach live with the process's input modes.
  liveModes: Schema.optional(TerminalLiveModes),
  exitCode: Schema.NullOr(Schema.Int),
  exitSignal: Schema.NullOr(Schema.Int),
  updatedAt: Schema.String,
  screenSource: Schema.optional(TerminalScreenSource),
  // Only restorable views may be parked; absent means not restorable.
  restorable: Schema.optional(Schema.Boolean),
  endedReason: Schema.optional(TerminalEndedReason),
});
export type TerminalSessionSnapshot = typeof TerminalSessionSnapshot.Type;

const TerminalEventBaseSchema = Schema.Struct({
  threadId: Schema.String.check(Schema.isNonEmpty()),
  terminalId: Schema.String.check(Schema.isNonEmpty()),
  createdAt: Schema.String,
});

const TerminalStartedEvent = Schema.Struct({
  ...TerminalEventBaseSchema.fields,
  type: Schema.Literal("started"),
  snapshot: TerminalSessionSnapshot,
});

const TerminalOutputEvent = Schema.Struct({
  ...TerminalEventBaseSchema.fields,
  type: Schema.Literal("output"),
  data: Schema.String,
});

const TerminalExitedEvent = Schema.Struct({
  ...TerminalEventBaseSchema.fields,
  type: Schema.Literal("exited"),
  runtimeGeneration: Schema.optional(Schema.String),
  exitCode: Schema.NullOr(Schema.Int),
  exitSignal: Schema.NullOr(Schema.Int),
});

const TerminalErrorEvent = Schema.Struct({
  ...TerminalEventBaseSchema.fields,
  type: Schema.Literal("error"),
  runtimeGeneration: Schema.optional(Schema.String),
  message: Schema.String.check(Schema.isNonEmpty()),
});

const TerminalClearedEvent = Schema.Struct({
  ...TerminalEventBaseSchema.fields,
  type: Schema.Literal("cleared"),
});

const TerminalRestartedEvent = Schema.Struct({
  ...TerminalEventBaseSchema.fields,
  type: Schema.Literal("restarted"),
  snapshot: TerminalSessionSnapshot,
});

const TerminalActivityEvent = Schema.Struct({
  ...TerminalEventBaseSchema.fields,
  type: Schema.Literal("activity"),
  hasRunningSubprocess: Schema.Boolean,
  subprocessKnown: Schema.optional(Schema.Boolean), // absent: known (older servers)
});

const TerminalAgentIdentityEvent = Schema.Struct({
  ...TerminalEventBaseSchema.fields,
  type: Schema.Literal("agentIdentity"),
  runtimeGeneration: Schema.optional(Schema.String),
  provider: Schema.NullOr(ProviderKind),
  agent: Schema.optional(Schema.NullOr(TerminalAgentIdentity)),
});

export const TerminalEvent = Schema.Union([
  TerminalStartedEvent,
  TerminalOutputEvent,
  TerminalExitedEvent,
  TerminalErrorEvent,
  TerminalClearedEvent,
  TerminalRestartedEvent,
  TerminalActivityEvent,
  TerminalAgentIdentityEvent,
]);
export type TerminalEvent = typeof TerminalEvent.Type;

export class TerminalCwdError extends Schema.TaggedError<TerminalCwdError>()("TerminalCwdError", {
  cwd: Schema.String,
  reason: Schema.Literals(["notFound", "notDirectory", "statFailed", "timedOut"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    if (this.reason === "timedOut")
      return `Terminal folder resolution exceeded 10 seconds: ${this.cwd}`;
    if (this.reason === "notDirectory") {
      return `Terminal cwd is not a directory: ${this.cwd}`;
    }
    if (this.reason === "notFound") {
      return `Terminal cwd does not exist: ${this.cwd}`;
    }
    const causeMessage =
      this.cause && typeof this.cause === "object" && "message" in this.cause
        ? this.cause.message
        : undefined;
    return causeMessage
      ? `Failed to access terminal cwd: ${this.cwd} (${causeMessage})`
      : `Failed to access terminal cwd: ${this.cwd}`;
  }
}

export class TerminalHistoryError extends Schema.TaggedError<TerminalHistoryError>()(
  "TerminalHistoryError",
  {
    operation: Schema.Literals(["read", "truncate", "migrate"]),
    threadId: Schema.String,
    terminalId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return `Failed to ${this.operation} terminal history for thread: ${this.threadId}, terminal: ${this.terminalId}`;
  }
}

export const TerminalRuntimeLeaseReason = Schema.Literals([
  "storageFull",
  "databaseBusy",
  "conflict",
  "unknown",
]);
export type TerminalRuntimeLeaseReason = typeof TerminalRuntimeLeaseReason.Type;

export class TerminalRuntimeLeaseError extends Schema.TaggedError<TerminalRuntimeLeaseError>()(
  "TerminalRuntimeLeaseError",
  {
    cwd: Schema.String,
    reason: TerminalRuntimeLeaseReason,
  },
) {
  override get message() {
    return `Failed to reserve terminal runtime lease for: ${this.cwd}`;
  }
}

export class TerminalSessionLookupError extends Schema.TaggedError<TerminalSessionLookupError>()(
  "TerminalSessionLookupError",
  {
    threadId: Schema.String,
    terminalId: Schema.String,
  },
) {
  override get message() {
    // Shown to users: no thread or terminal ids (they stay on the error's fields).
    return "This terminal no longer exists. Open a new terminal.";
  }
}

export class TerminalNotRunningError extends Schema.TaggedError<TerminalNotRunningError>()(
  "TerminalNotRunningError",
  {
    threadId: Schema.String,
    terminalId: Schema.String,
  },
) {
  override get message() {
    return "This terminal is not running. Restart it or open a new terminal.";
  }
}

export class TerminalExecutionTargetError extends Schema.TaggedError<TerminalExecutionTargetError>()(
  "TerminalExecutionTargetError",
  {
    threadId: Schema.String,
    terminalId: Schema.String,
    executionTargetId: ExecutionTargetId,
    detail: Schema.String,
    // restartNotStarted is emitted only before any stop/spawn mutation of the pane.
    reason: Schema.optional(
      Schema.Literals(["staleGeneration", "restartNotStarted", "directShellUnconfirmed"]),
    ),
    /** SSH reason and specifics when an SSH failure caused it; the message stays value-free. */
    ssh: Schema.optional(SshErrorInfo),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    const detail = this.detail.trim();
    return `The terminal could not run on this workspace's host.${detail ? ` ${detail}` : ""}`;
  }
}

export const TerminalError = Schema.Union([
  TerminalCwdError,
  TerminalHistoryError,
  TerminalRuntimeLeaseError,
  TerminalSessionLookupError,
  TerminalNotRunningError,
  TerminalExecutionTargetError,
  TerminalLimitError,
]);
export type TerminalError = typeof TerminalError.Type;
