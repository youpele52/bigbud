/**
 * Pure projection of OpenCode V2 replies the parent starts on its own.
 *
 * After a user turn's own closing idle, a native subagent report wakes the parent, which may
 * reply without any user message. Each such busy period (reports, assistant output, closing
 * idle) is one provider-initiated turn, identified by its first report's native message ID so
 * it is rebuilt identically from native history after a restart. As in a user turn, an idle with
 * background shells still owned does not end the period: their completion notices continue it.
 *
 * Fails closed (`undefined`): a report from an unknown child, assistant output with no
 * attributed input, user-run shell/skill input, or any other unrecognised synthetic input.
 *
 * @module OpencodeV2Runtime.providerTurns.projection
 */
import type {
  SessionMessageAssistant,
  SessionMessageIdle,
  SessionMessageInfo,
} from "@opencode/client";
import { makeV2ShellLedger } from "./Runtime.background.shells.ts";
import { isV2NativeInstructionLoad } from "./Runtime.instruction.projection.ts";
import { noteV2SubagentLaunches, v2SubagentReport } from "./Runtime.subagents.ledger.ts";

/** Bound on rebuilt provider-initiated turns per read; later ones wait for the next repair. */
export const V2_PROVIDER_TURN_LIMIT = 32;

export interface V2ProviderInitiatedInterval {
  /** Native ID of the report that woke the parent; stable across restarts. */
  readonly id: string;
  readonly reports: readonly string[];
  readonly assistants: readonly SessionMessageAssistant[];
  /** Closing idle marker, if the parent has finished replying. */
  readonly idle?: SessionMessageIdle;
  /** A user message arrived before this interval's idle; the user's turn supersedes it. */
  readonly superseded?: true;
}

export interface V2ProviderInitiatedProjection {
  readonly turns: readonly V2ProviderInitiatedInterval[];
  /** Children still running after the projected history. */
  readonly subagents: ReadonlySet<string>;
}

interface OpenInterval {
  readonly id: string;
  readonly reports: string[];
  readonly assistants: SessionMessageAssistant[];
  readonly shells: ReturnType<typeof makeV2ShellLedger>;
  toolUse: boolean;
  /** Worst outcome of the period's idle markers so far. */
  outcome?: SessionMessageIdle["outcome"];
}

const close = (
  open: OpenInterval,
  end: Pick<V2ProviderInitiatedInterval, "idle" | "superseded">,
): V2ProviderInitiatedInterval => ({
  id: open.id,
  reports: open.reports,
  assistants: open.assistants,
  ...end,
});

/** `messages` start right after a closed user turn's idle and end at the next user input. */
export function projectV2ProviderInitiatedTurns(
  messages: readonly SessionMessageInfo[],
  subagents: ReadonlySet<string>,
  workspace?: string,
): V2ProviderInitiatedProjection | undefined {
  const children = new Set(subagents);
  const turns: V2ProviderInitiatedInterval[] = [];
  let open: OpenInterval | undefined;
  for (const message of messages) {
    if (turns.length >= V2_PROVIDER_TURN_LIMIT) break;
    if (message.type === "user") {
      if (open) turns.push(close(open, { superseded: true }));
      open = undefined;
      break;
    }
    if (message.type === "shell" || message.type === "skill") return undefined;
    if (message.type === "synthetic") {
      if (open?.toolUse && isV2NativeInstructionLoad(message, workspace)) continue;
      const report = v2SubagentReport(message);
      if (report === null) {
        if (!open?.shells.acceptNotice(message)) return undefined;
        continue;
      }
      if (!report || !children.delete(report.childId)) return undefined;
      if (open) open.reports.push(message.id);
      else
        open = {
          id: message.id,
          reports: [message.id],
          assistants: [],
          shells: makeV2ShellLedger(),
          toolUse: false,
        };
      continue;
    }
    if (message.type === "assistant") {
      if (!open) return undefined; // No attributed input justified a new busy period.
      if (!noteV2SubagentLaunches(message, children) || !open.shells.noteLaunches(message))
        return undefined;
      open.assistants.push(message);
      open.toolUse ||= message.content.some((part) => part.type === "tool");
      continue;
    }
    if (message.type === "idle" && open) {
      if (
        open.outcome !== "interrupted" &&
        (message.outcome !== "succeeded" || open.outcome === undefined)
      )
        open.outcome = message.outcome;
      if (open.shells.pending.size) continue;
      turns.push(close(open, { idle: { ...message, outcome: open.outcome! } }));
      open = undefined;
    }
    // Agent/model/location switches, system notes and compaction are not input.
  }
  if (open && turns.length < V2_PROVIDER_TURN_LIMIT) turns.push(close(open, {}));
  return { turns, subagents: children };
}
