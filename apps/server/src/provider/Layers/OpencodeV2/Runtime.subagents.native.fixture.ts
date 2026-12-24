/**
 * Redacted OpenCode V2 subagent shapes, from recorded native 2.6.3–2.6.6 sessions
 * (read-only inspection of the local OpenCode database, 23 December 2026).
 *
 * Kept: message types, order, tool and metadata keys and values that drive behaviour.
 * Removed: all user, prompt and reply text, model names, credentials and native response IDs.
 * IDs are synthetic. Recorded facts:
 * - The `subagent` call completes at once with `metadata: { sessionID, status: "running",
 *   truncated: false }`; input keys are `agent`, `description`, `prompt`, plus `sessionID` when
 *   an earlier child is continued.
 * - Reports are `synthetic` parent messages with
 *   `metadata: { source: "subagent", childID, agent, state: "completed" }`, arriving either inside
 *   the parent's busy period or after its idle marker (the parent then replies on its own).
 * - A continued child reported once for two launches.
 * - Only `state: "completed"` was recorded; failed or cancelled values are unverified.
 */
import type {
  SessionMessageAssistant,
  SessionMessageIdle,
  SessionMessageInfo,
} from "@opencode/client";

let clock = 10;
const time = () => ++clock;

export function nativeLaunch(
  id: string,
  childID: string,
  agent = "reviewer",
  options: { readonly continued?: boolean; readonly settled?: boolean } = {},
): SessionMessageAssistant {
  const created = time();
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "synthetic-provider", id: "synthetic-model" },
    time: { created, ...(options.settled === false ? {} : { completed: created + 1 }) },
    finish: "tool-calls",
    cost: 0,
    tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    content: [
      { type: "text", text: "[redacted]" },
      {
        type: "tool",
        id: `call_${id}`,
        name: "subagent",
        time: { created, completed: created },
        state: {
          status: "completed",
          input: {
            agent,
            description: "[redacted description]",
            prompt: "[redacted prompt]",
            ...(options.continued ? { sessionID: childID } : {}),
          },
          content: [{ type: "text", text: "[redacted]" }],
          metadata: { sessionID: childID, status: "running", truncated: false },
        },
      },
    ],
  };
}

export function nativeReply(id: string, text = `reply ${id}`): SessionMessageAssistant {
  const created = time();
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "synthetic-provider", id: "synthetic-model" },
    time: { created, completed: created + 1 },
    finish: "stop",
    cost: 0.001,
    tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    content: [{ type: "text", text }],
  };
}

export function nativeReport(
  id: string,
  childID: string,
  agent = "reviewer",
  state: string = "completed",
): SessionMessageInfo {
  return {
    id,
    type: "synthetic",
    time: { created: time() },
    text: "[redacted report]",
    metadata: { source: "subagent", childID, agent, state },
  };
}

export function nativeIdle(
  id: string,
  outcome: SessionMessageIdle["outcome"] = "succeeded",
): SessionMessageIdle {
  return { id, type: "idle", time: { created: time() }, outcome };
}

export function nativeUser(id: string): SessionMessageInfo {
  return { id, type: "user", text: "[redacted]", time: { created: time() } };
}

/** Recorded order (seq 30–268): launch, report inside the same busy period, then idle. */
export function reportWhileBusy(child = "ses_childBusy"): SessionMessageInfo[] {
  return [
    nativeLaunch("msg_launch", child, "systematic-debugging-assistant"),
    nativeReply("msg_working"),
    nativeReport("msg_report", child, "systematic-debugging-assistant"),
    nativeReply("msg_after_report"),
    nativeIdle("msg_idle"),
  ];
}

/** Recorded order (seq 349–399): the turn ends, then the report wakes the parent. */
export function reportAfterIdle(child = "ses_childLate"): {
  readonly turn: SessionMessageInfo[];
  readonly wake: SessionMessageInfo[];
} {
  return {
    turn: [nativeLaunch("msg_launch_late", child), nativeIdle("msg_turn_idle")],
    wake: [
      nativeReport("msg_wake_report", child),
      nativeReply("msg_own_reply", "parent reply after the report"),
      nativeIdle("msg_own_idle"),
    ],
  };
}
