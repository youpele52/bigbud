/**
 * Pure reading of OpenCode V2 native subagent launches and reports from parent history.
 *
 * Recorded 2.6.x evidence (see `Runtime.subagents.native.fixture.ts`): the parent's `subagent`
 * tool call completes at once with `metadata: { sessionID, status: "running" }`, and the child
 * later reports through a `synthetic` parent message with
 * `metadata: { source: "subagent", childID, agent, state }`. Only `state: "completed"` has been
 * recorded; any other state is terminal but not success. One child can be continued (the tool
 * input names its `sessionID`) and report again.
 *
 * The ledger is rebuilt from native history on every read, so it survives restarts without new
 * persisted state. Unrecognised shapes are reported as `undefined` so callers fail closed.
 *
 * @module OpencodeV2Runtime.subagents.ledger
 */
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client";
import { V2_SUBAGENT_MAX_CHILDREN, V2_SUBAGENT_TOOL_NAME } from "./Runtime.subagents.map.ts";

const CHILD_ID = /^ses_[A-Za-z0-9_-]{1,100}$/;

export const isV2ChildSessionId = (value: unknown): value is string =>
  typeof value === "string" && CHILD_ID.test(value);

/**
 * The background child a parent `subagent` call launched or continued, which will report later.
 * `null`: no pending child (call not finished, failed, or not claiming a running child; a later
 * report from such a child is then unknown and fails closed). `undefined`: a running child
 * without a valid session ID.
 */
export function v2SubagentLaunch(part: SessionMessageAssistantTool): string | null | undefined {
  if (part.name !== V2_SUBAGENT_TOOL_NAME || part.state.status !== "completed") return null;
  const metadata = part.state.metadata;
  if (metadata?.status !== "running") return null;
  return isV2ChildSessionId(metadata.sessionID) ? metadata.sessionID : undefined;
}

export interface V2SubagentReport {
  readonly childId: string;
  /** Native report state. Only `completed` is success; anything else is terminal, not success. */
  readonly completed: boolean;
}

/** `null` when the message is not a subagent report; `undefined` when it is malformed. */
export function v2SubagentReport(message: SessionMessageInfo): V2SubagentReport | null | undefined {
  if (message.type !== "synthetic" || message.metadata?.source !== "subagent") return null;
  const { childID, state } = message.metadata;
  if (!isV2ChildSessionId(childID) || typeof state !== "string" || !state) return undefined;
  return { childId: childID, completed: state === "completed" };
}

/**
 * Track one assistant's launches. Returns false for an unrecognised launch or when the
 * per-parent child bound would be exceeded.
 */
export function noteV2SubagentLaunches(message: SessionMessageInfo, pending: Set<string>): boolean {
  if (message.type !== "assistant") return true;
  for (const part of message.content) {
    if (part.type !== "tool" || part.name !== V2_SUBAGENT_TOOL_NAME) continue;
    const child = v2SubagentLaunch(part);
    if (child === undefined) return false;
    if (child === null || pending.has(child)) continue;
    if (pending.size >= V2_SUBAGENT_MAX_CHILDREN) return false;
    pending.add(child);
  }
  return true;
}

/** Children launched in `messages` whose report has not arrived yet. Lenient: history only. */
export function v2PendingSubagents(messages: readonly SessionMessageInfo[]): Set<string> {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.type === "assistant") noteV2SubagentLaunches(message, pending);
    const report = v2SubagentReport(message);
    if (report) pending.delete(report.childId);
  }
  return pending;
}
