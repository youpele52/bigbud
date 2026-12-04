/**
 * Attaches the structured `ssh` payload (typed reason, auth mode, details) to RPC errors whose
 * schema carries it, at the RPC boundary, from the error's `.cause` chain.
 *
 * Only the `ssh` field is added: the error's name and message (what a trace or log records) are
 * unchanged, so the details reach the client and nothing else. Messages themselves are made
 * value-free where they are built.
 *
 * @module sshErrorDetails.attach
 */
import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas.ts";

import { sshErrorInfoOf } from "./sshErrorDetails.ts";

/** Contract errors with an optional `ssh` field (the RPC errors an SSH failure can cause). */
const SSH_CAPABLE_ERROR_TAGS = new Set([
  "GitCommandError",
  "GitExecutionTargetError",
  "GitManagerError",
  "TerminalExecutionTargetError",
  "OrchestrationDispatchCommandError",
  "ProjectSearchEntriesError",
  "ProjectListDirectoryError",
  "ProjectReadFilePreviewError",
  "ProjectWriteFileError",
  "ProjectEntryMutationError",
  "ServerVerifyExecutionTargetError",
  "ServerListRemoteFoldersError",
]);

const readField = (value: object, key: string): unknown => (value as Record<string, unknown>)[key];

/**
 * The same error with `ssh` set when its `.cause` chain is an SSH failure; any other error (or
 * one that already carries `ssh`) is returned untouched.
 */
export function attachSshInfo<E>(error: E): E {
  if (typeof error !== "object" || error === null) return error;
  const tag = readField(error, "_tag");
  if (typeof tag !== "string" || !SSH_CAPABLE_ERROR_TAGS.has(tag)) return error;
  if (readField(error, "ssh") !== undefined) return error;
  const cause = readField(error, "cause");
  if (cause === undefined || cause === null) return error;
  const target = readField(error, "executionTargetId");
  const info = sshErrorInfoOf(
    cause,
    typeof target === "string" && target !== "unknown" && target !== LOCAL_EXECUTION_TARGET_ID
      ? target
      : undefined,
  );
  if (info === undefined) return error;
  try {
    Object.defineProperty(error, "ssh", { value: info, enumerable: true, configurable: true });
  } catch {
    // A frozen error keeps its text-only form; the web falls back to the text.
  }
  return error;
}
