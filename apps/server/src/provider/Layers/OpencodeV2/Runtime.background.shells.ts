/**
 * Background shells one busy period owns: launched by its direct tool calls and closed by the
 * matching native completion notice. Shared by user and provider-initiated turn projections.
 *
 * @module OpencodeV2Runtime.background.shells
 */
import type { SessionMessageAssistant, SessionMessageSynthetic } from "@opencode/client";
import { V2_SUBAGENT_TOOL_NAME } from "./Runtime.subagents.map.ts";

// Only these direct native tools are covered by the shell continuation contract. Code-mode and
// custom tools can hide background work; subagents are tracked by their own launch/report pair.
const directTools = new Set(["shell", "read", "glob", "grep"]);

export function makeV2ShellLedger() {
  const shells = new Set<string>(),
    pending = new Set<string>();
  let unsupportedTool = false;
  let unconfirmedShell = false;
  return {
    shells: shells as ReadonlySet<string>,
    pending: pending as ReadonlySet<string>,
    /** Returns false when the assistant's shell work cannot be accounted for. */
    noteLaunches(message: SessionMessageAssistant): boolean {
      for (const part of message.content) {
        if (part.type !== "tool") continue;
        if (!directTools.has(part.name) && part.name !== V2_SUBAGENT_TOOL_NAME)
          unsupportedTool = true;
        if (
          part.name === "shell" &&
          (part.state.status !== "completed" ||
            !["running", "completed"].includes(String(part.state.metadata?.status)))
        )
          unconfirmedShell = true;
        if (
          part.name !== "shell" ||
          part.state.status !== "completed" ||
          part.state.metadata?.status !== "running"
        )
          continue;
        const id = part.state.metadata.shellID;
        if (
          typeof id !== "string" ||
          !/^sh_[A-Za-z0-9_-]{1,100}$/.test(id) ||
          shells.has(id) ||
          shells.size >= 64
        )
          return false;
        shells.add(id);
        pending.add(id);
      }
      return !(shells.size && (unsupportedTool || unconfirmedShell));
    },
    /** Returns false unless this is the completion notice of a still-pending owned shell. */
    acceptNotice(message: SessionMessageSynthetic): boolean {
      const metadata = message.metadata;
      const id = metadata?.shellID;
      if (
        unsupportedTool ||
        metadata?.source !== "shell" ||
        typeof id !== "string" ||
        metadata.jobID !== id ||
        !pending.has(id) ||
        !["completed", "error", "cancelled"].includes(String(metadata.state))
      )
        return false;
      pending.delete(id);
      return true;
    },
  };
}
