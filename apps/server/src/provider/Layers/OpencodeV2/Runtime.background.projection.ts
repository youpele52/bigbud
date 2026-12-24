import type {
  SessionMessageInfo,
  SessionMessageAssistant,
  SessionMessageIdle,
} from "@opencode/client";
import { isV2NativeInstructionLoad } from "./Runtime.instruction.projection.ts";
import { noteV2SubagentLaunches, v2SubagentReport } from "./Runtime.subagents.ledger.ts";
import { makeV2ShellLedger } from "./Runtime.background.shells.ts";

export interface V2TurnProjection {
  readonly assistants: SessionMessageAssistant[];
  readonly idle: SessionMessageIdle | undefined;
  readonly terminalOutcome?: SessionMessageIdle["outcome"];
  readonly background?: { readonly shellIds: readonly string[]; readonly pending: number };
  /** Index of the idle marker that closed this turn; later messages belong to newer turns. */
  readonly end?: number;
  /** Native subagents still running after this interval (launched now or earlier). */
  readonly subagents?: ReadonlySet<string>;
}

/** Scan delivered native input, including exact owned shell notifications across busy periods.
 * `subagents` holds children launched before this interval; it is copied, never mutated. */
export function projectV2TurnInterval(
  messages: readonly SessionMessageInfo[],
  nativeCompletions?: ReadonlySet<string>,
  workspace?: string,
  subagents: ReadonlySet<string> = new Set(),
): V2TurnProjection | undefined {
  const assistants: SessionMessageAssistant[] = [];
  const ledger = makeV2ShellLedger();
  const { shells, pending } = ledger;
  const children = new Set(subagents);
  let idle: SessionMessageIdle | undefined;
  let idleIndex: number | undefined;
  let outcome: SessionMessageIdle["outcome"] | undefined;
  let toolUse = false;
  const result = (): V2TurnProjection => ({
    assistants,
    idle: pending.size ? undefined : idle,
    ...(outcome ? { terminalOutcome: outcome } : {}),
    ...(shells.size ? { background: { shellIds: [...shells], pending: pending.size } } : {}),
    ...(idle && !pending.size && idleIndex !== undefined ? { end: idleIndex } : {}),
    ...(children.size ? { subagents: children } : {}),
  });
  for (const [index, message] of messages.entries()) {
    if (message.type === "user") return idle && !pending.size ? result() : undefined;
    if (message.type === "shell" || message.type === "skill") return undefined;
    if (message.type === "synthetic") {
      if (nativeCompletions?.has(message.id)) {
        idle = undefined;
        continue;
      }
      // A nested instruction file loaded by this turn's own tool use is native context, not
      // input: it neither opens a busy period nor needs its own terminal marker.
      if (toolUse && !idle && isV2NativeInstructionLoad(message, workspace)) continue;
      const report = v2SubagentReport(message);
      if (report !== null) {
        // After this turn's own closing idle, a report wakes the parent on its own: that reply
        // is a provider-initiated turn, never part of this user turn.
        if (idle && !pending.size) return result();
        if (!report || !children.delete(report.childId)) return undefined;
        // A report during a busy period is ordinary input to it; after an interrupted idle with
        // shells still owned, it continues this turn and needs its own terminal marker.
        if (idle) idle = undefined;
        continue;
      }
      if (!ledger.acceptNotice(message)) return undefined;
      idle = undefined; // A delivered notification must have its own subsequent terminal marker.
    }
    if (message.type === "assistant") {
      if (idle) return undefined; // No attributed input justified a new busy period.
      assistants.push(message);
      if (!noteV2SubagentLaunches(message, children)) return undefined;
      toolUse ||= message.content.some((part) => part.type === "tool");
      if (!ledger.noteLaunches(message)) return undefined;
    }
    if (message.type === "idle") {
      idle = message;
      idleIndex = index;
      outcome =
        outcome === "interrupted" || message.outcome === "interrupted"
          ? "interrupted"
          : outcome === "failed" || message.outcome === "failed"
            ? "failed"
            : "succeeded";
      if (!shells.size && !nativeCompletions?.size) return result(); // Preserve ordinary one-input interval behavior.
    }
  }
  return result();
}
