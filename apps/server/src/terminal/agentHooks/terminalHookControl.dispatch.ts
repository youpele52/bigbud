import { createTerminalHookClaudeTitleLookup } from "./terminalHookClaudeTitle.ts";
import { Effect } from "effect";
import type { TerminalActivityShape } from "../Services/TerminalActivity.ts";
import type { TerminalHookUpdate } from "./terminalHookControl.protocol.ts";
import type { TerminalHookLaunchProvider } from "./terminalHookLaunchBroker.ts";

export interface TerminalHookBinding {
  readonly cwd?: string;
  readonly pane: string;
  readonly launch: string;
  readonly runtimeGeneration: string;
  readonly threadId: string;
  readonly terminalId: string;
  /** The launched provider; only Claude completions resolve a native title. */
  readonly provider?: TerminalHookLaunchProvider;
  /** Must check both current session identity and runtime generation at delivery time. */
  readonly isCurrent: () => boolean;
}

export interface TerminalHookCompletionLease {
  /** Deliver only updates polled by the companion associated with this binding lease. */
  readonly dispatch: (update: TerminalHookUpdate) => Promise<boolean>;
  readonly close: () => void;
}

interface BoundTarget {
  readonly binding: TerminalHookBinding;
  lastRevision?: bigint;
  published?: boolean;
}

type DispatchActivity = Pick<TerminalActivityShape, "finished"> &
  Partial<Pick<TerminalActivityShape, "agentStatus">>;

/**
 * Routes live native completion facts to finished work and each accepted snapshot to the
 * in-memory status stream. Snapshots never create finished-work attention.
 */
export class TerminalHookCompletionDispatcher {
  private readonly bindings = new Map<string, BoundTarget>();
  private readonly delivered = new Set<string>();

  constructor(
    private readonly activity: DispatchActivity,
    private readonly now: () => number = Date.now,
    private readonly lookupTitle = createTerminalHookClaudeTitleLookup(),
  ) {}

  bind(binding: TerminalHookBinding): TerminalHookCompletionLease {
    const target: BoundTarget = { binding };
    const key = this.key(binding.pane, binding.launch);
    this.bindings.set(key, target);
    return {
      dispatch: (update) => this.dispatchFor(target, update),
      close: () => {
        if (this.bindings.get(key) !== target) return;
        this.bindings.delete(key);
        if (target.published && this.activity.agentStatus)
          Effect.runFork(this.activity.agentStatus(binding.threadId, binding.terminalId, null));
      },
    };
  }

  private async dispatchFor(target: BoundTarget, update: TerminalHookUpdate): Promise<boolean> {
    const { binding } = target;
    const key = this.key(update.pane, update.launch);
    if (this.bindings.get(key) !== target || !binding.isCurrent()) return false;
    const revision = BigInt(update.snapshot.revision);
    if (target.lastRevision !== undefined && revision <= target.lastRevision) return false;
    target.lastRevision = revision;
    if (this.activity.agentStatus) {
      target.published = true;
      await Effect.runPromise(
        this.activity.agentStatus(binding.threadId, binding.terminalId, {
          runtimeGeneration: binding.runtimeGeneration,
          revision: update.snapshot.revision,
          state: update.snapshot.status,
        }),
      );
    }
    if (update.completedTurn === undefined) return false;

    const completionId = `${binding.launch}:${update.completedTurn}`;
    const identity = `${binding.runtimeGeneration}:${completionId}`;
    if (this.delivered.has(identity)) return false;
    this.delivered.add(identity);
    if (this.delivered.size > 256)
      this.delivered.delete(this.delivered.values().next().value as string);
    const isCurrent = () => this.bindings.get(key) === target && binding.isCurrent();
    const title =
      binding.cwd && update.claudeSessionId && (binding.provider ?? "claude") === "claude"
        ? await this.lookupTitle({ cwd: binding.cwd, sessionId: update.claudeSessionId, isCurrent })
        : undefined;
    if (!isCurrent()) return false;
    await Effect.runPromise(
      this.activity.finished(binding.threadId, binding.terminalId, {
        atMs: this.now(),
        exitCode: null,
        durationMs: null,
        source: "agent-hook",
        agentCompletion: {
          runtimeGeneration: binding.runtimeGeneration,
          completionId,
          proof: "turn",
          ...(title ? { title } : {}),
        },
      }),
    );
    return true;
  }

  private key(pane: string, launch: string): string {
    return `${pane}/${launch}`;
  }
}
