import type { TerminalFinishedItem } from "@bigbud/contracts/workspace/terminal.activity.ts";
import {
  terminalFinishedCommand,
  terminalFinishedStatus,
} from "../components/sidebar/Sidebar.terminalFinished.logic";

export interface TerminalFinishedCopy {
  readonly title: string;
  readonly body: string;
  /** Toast severity: red for a non-zero exit, green for done. */
  readonly type: "error" | "success";
}

export function buildTerminalFinishedCopy(
  item: TerminalFinishedItem,
  threadTitle: string | undefined,
  paneLabel?: string,
  providerName?: string,
): TerminalFinishedCopy {
  const completion = item.source === "agent-hook" ? item.agentCompletion : undefined;
  if (completion) {
    const name =
      completion.title ||
      threadTitle?.trim() ||
      paneLabel?.trim() ||
      providerName ||
      "Terminal agent";
    const taskCompleted = completion.proof === "task";
    return {
      title: taskCompleted ? "Task completed" : "Turn finished",
      body: taskCompleted ? `“${name}” has completed its task.` : `“${name}” finished its turn.`,
      type: "success",
    };
  }

  const { failed, status } = terminalFinishedStatus(item);
  const title =
    item.source === "agent-hook"
      ? "Terminal agent finished"
      : failed
        ? "Terminal command failed"
        : "Terminal command finished";
  const parts = [terminalFinishedCommand(item), status, threadTitle].filter(
    (part): part is string => Boolean(part),
  );
  return { title, body: parts.join(" · "), type: failed ? "error" : "success" };
}

export function terminalFinishedNotificationKey(threadId: string, item: TerminalFinishedItem) {
  if (item.source === "agent-hook" && item.agentCompletion) {
    const { runtimeGeneration, completionId } = item.agentCompletion;
    return `structured:${threadId}:${item.terminalId}:${runtimeGeneration}:${completionId}`;
  }
  return `${threadId}:${item.terminalId}:${item.finishedAt}`;
}
