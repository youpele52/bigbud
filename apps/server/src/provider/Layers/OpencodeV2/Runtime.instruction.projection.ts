import type { SessionMessageInfo } from "@opencode/client";
import { posix, win32 } from "node:path";

const INSTRUCTION_PATH_LIMIT = 64;

/**
 * OpenCode loads nested instruction files (AGENTS.md and friends) lazily: reading a file or
 * listing a directory below the workspace appends the instruction text to session history as a
 * synthetic message, mid-turn. That entry is native context, not a new input, so it must not be
 * read as a foreign writer taking over the admitted turn.
 *
 * Only the native shape is accepted: instruction paths inside the admitted workspace, with the
 * text naming the first path. Position (busy period, after tool use) is the caller's check.
 * Metadata is not a receipt; this relies on bigbud being the sole input writer of the
 * conversation, the same assumption the shell continuation contract makes.
 */
export function isV2NativeInstructionLoad(
  message: SessionMessageInfo,
  workspace: string | undefined,
): boolean {
  if (message.type !== "synthetic" || !workspace) return false;
  const instruction = message.metadata?.instruction;
  if (!instruction || typeof instruction !== "object" || Array.isArray(instruction)) return false;
  const paths: unknown = (instruction as { readonly paths?: unknown }).paths;
  if (!Array.isArray(paths) || !paths.length || paths.length > INSTRUCTION_PATH_LIMIT) return false;
  if (!paths.every((path) => insideWorkspace(path, workspace))) return false;
  return message.text.startsWith(`Instructions from: ${paths[0]}\n`);
}

/** The workspace may live on a remote host, so its own shape picks the path rules. */
function insideWorkspace(path: unknown, workspace: string) {
  const rules = /^[A-Za-z]:[\\/]|^\\\\/.test(workspace) ? win32 : posix;
  if (typeof path !== "string" || !rules.isAbsolute(workspace) || !rules.isAbsolute(path))
    return false;
  const offset = rules.relative(workspace, path);
  return (
    Boolean(offset) &&
    !rules.isAbsolute(offset) &&
    offset !== ".." &&
    !offset.startsWith(`..${rules.sep}`)
  );
}
