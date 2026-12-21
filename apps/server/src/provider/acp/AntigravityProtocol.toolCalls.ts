/**
 * Normalises agy tool calls before they become canonical runtime events.
 *
 * Adapted from upstream t3code `acp/AntigravityProtocol.ts` (`normalizeAntigravityToolCall`,
 * payload bounding, `withoutT3McpToolSummary`) and `acp/AntigravityAcpSupport.ts` (MCP title
 * matching). bigbud's runtime has no session-update transform hook, so this works on the parsed
 * `AcpToolCallState` the adapter receives. Left behind: subagent, swarm and edit-patch parts.
 *
 * - `run_command`: the command comes from `CommandLine` (bigbud's parser only reads `command`),
 *   with cwd and output; agy reports a non-zero exit as completed, so it is marked failed.
 * - MCP tools are named `mcp_<server>_<tool>` (G7); agy adds `toolSummary` to their arguments,
 *   which is stripped from bigbud's own orchestration tools only.
 * - Text is bounded to 8,000 characters (tail kept; command lines keep their head).
 *
 * @module AntigravityProtocol.toolCalls
 */
import type { AcpToolCallState } from "./AcpRuntimeModel.ts";
import { ANTIGRAVITY_ORCHESTRATION_MCP_SERVER } from "./AntigravityAcpSupport.ts";

export const ANTIGRAVITY_TOOL_TEXT_LIMIT = 8_000;
const TRUNCATED_HEAD = "[Earlier output truncated]\n\n";
const TRUNCATED_COMMAND = "\n\n[Command truncated]";
const MAX_NODES = 512;
const MAX_TOTAL_TEXT = 64_000;
const MAX_DEPTH = 12;

const COMMAND_KEYS = ["CommandLine", "command_line", "commandLine", "command"] as const;
const CWD_KEYS = ["Cwd", "WorkingDirectory", "working_dir", "workingDir", "cwd"] as const;
const OUTPUT_KEYS = ["combinedOutput", "combined_output"] as const;
const EXIT_KEYS = ["exitCode", "exit_code"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function firstString(value: unknown, keys: ReadonlyArray<string>): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    const entry = value[key];
    if (typeof entry === "string" && entry.trim().length > 0) return entry;
  }
  return undefined;
}

function firstInt(value: unknown, keys: ReadonlyArray<string>): number | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    const entry = value[key];
    if (typeof entry === "number" && Number.isInteger(entry)) return entry;
  }
  return undefined;
}

/** Keeps the tail of long tool text. */
export function boundAntigravityToolText(
  text: string,
  limit = ANTIGRAVITY_TOOL_TEXT_LIMIT,
): string {
  if (text.length <= limit) return text;
  return `${TRUNCATED_HEAD}${text.slice(-limit).replace(/^[\uDC00-\uDFFF]/u, "")}`;
}

/** A command line's program and target are at its start, so it keeps its head. */
export function boundAntigravityCommandLine(
  text: string,
  limit = ANTIGRAVITY_TOOL_TEXT_LIMIT,
): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "")}${TRUNCATED_COMMAND}`;
}

interface Budget {
  nodes: number;
  text: number;
}

function sanitize(value: unknown, budget: Budget, depth: number, key?: string): unknown {
  if (depth > MAX_DEPTH || budget.nodes-- <= 0) return undefined;
  if (typeof value === "string") {
    if (/^data:image\//i.test(value) || budget.text <= 0) return undefined;
    const limit = Math.min(ANTIGRAVITY_TOOL_TEXT_LIMIT, budget.text);
    const bounded =
      key !== undefined && (COMMAND_KEYS as ReadonlyArray<string>).includes(key)
        ? boundAntigravityCommandLine(value, limit)
        : boundAntigravityToolText(value, limit);
    budget.text -= bounded.length;
    return bounded;
  }
  if (Array.isArray(value)) {
    const result: Array<unknown> = [];
    for (const entry of value) {
      if (budget.nodes <= 0) break;
      const next = sanitize(entry, budget, depth + 1);
      if (next !== undefined) result.push(next);
    }
    return result;
  }
  if (!isRecord(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [entryKey, entry] of Object.entries(value)) {
    if (budget.nodes <= 0) break;
    // Image bytes are never kept in tool payloads.
    if (value.type === "image" && (entryKey === "data" || entryKey === "blob")) continue;
    const next = sanitize(entry, budget, depth + 1, entryKey);
    if (next !== undefined) result[entryKey] = next;
  }
  return result;
}

/** Bounds a tool payload: at most 512 nodes, 64,000 characters, 8,000 per string. */
export function sanitizeAntigravityToolPayload(payload: unknown): unknown {
  return sanitize(payload, { nodes: MAX_NODES, text: MAX_TOTAL_TEXT }, 0);
}

export interface AntigravityMcpToolIdentity {
  readonly server: string;
  readonly tool: string;
}

const MCP_TITLE = /^(?:Run|Running) (mcp_[A-Za-z0-9_-]+)\??$/;
const PROXIED_TITLE = /^MCP Tool ([A-Za-z0-9_-]+)\??$/;

/**
 * The server and tool of an MCP call: `mcp_<server>_<tool>` (title or `name`), or agy's
 * `call_mcp_tool` proxy whose raw input names `ServerName` and `ToolName`. Only servers in
 * `knownServers` are recognised, since both names may contain underscores.
 */
export function antigravityMcpToolIdentity(
  toolCall: Pick<AcpToolCallState, "title" | "data">,
  knownServers: ReadonlyArray<string> = [ANTIGRAVITY_ORCHESTRATION_MCP_SERVER],
): AntigravityMcpToolIdentity | undefined {
  const rawInput = toolCall.data.rawInput;
  const rawTitle = typeof toolCall.data.title === "string" ? toolCall.data.title : toolCall.title;
  const proxied = rawTitle ? PROXIED_TITLE.exec(rawTitle.trim())?.[1] : undefined;
  if (proxied !== undefined || toolCall.data.name === "call_mcp_tool") {
    const server = firstString(rawInput, ["ServerName"]);
    const tool = firstString(rawInput, ["ToolName"]);
    return server && tool && knownServers.includes(server) ? { server, tool } : undefined;
  }
  const qualified =
    (typeof toolCall.data.name === "string" ? toolCall.data.name : undefined) ??
    (rawTitle ? MCP_TITLE.exec(rawTitle.trim())?.[1] : undefined);
  if (!qualified?.startsWith("mcp_")) return undefined;
  for (const server of knownServers) {
    const prefix = `mcp_${server}_`;
    if (qualified.startsWith(prefix) && qualified.length > prefix.length) {
      return { server, tool: qualified.slice(prefix.length) };
    }
  }
  return undefined;
}

function withoutToolSummary(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const { toolSummary: _summary, ...rest } = value;
  for (const key of ["Arguments", "arguments"]) {
    if (isRecord(rest[key])) {
      const { toolSummary: _nested, ...args } = rest[key];
      rest[key] = args;
    }
  }
  return rest;
}

export function isAntigravityAskQuestionToolCall(
  toolCall: Pick<AcpToolCallState, "title" | "data">,
): boolean {
  if (toolCall.data.name === "ask_question") return true;
  const title = typeof toolCall.data.title === "string" ? toolCall.data.title : toolCall.title;
  return /^(?:Run|Running) ask_question\??$/.test(title?.trim() ?? "");
}

export function normalizeAntigravityToolCall(toolCall: AcpToolCallState): AcpToolCallState {
  const rawInput = toolCall.data.rawInput;
  const rawOutput = toolCall.data.rawOutput;
  const nativeCommand =
    firstString(rawInput, COMMAND_KEYS) ?? firstString(rawOutput, ["commandLine", "command_line"]);
  const command = nativeCommand
    ? boundAntigravityCommandLine(nativeCommand.trim())
    : toolCall.command;
  const nativeCwd = firstString(rawInput, CWD_KEYS) ?? firstString(rawOutput, CWD_KEYS);
  const output = firstString(rawOutput, OUTPUT_KEYS);
  const exitCode = firstInt(rawOutput, EXIT_KEYS);
  const kind = toolCall.kind ?? (nativeCommand !== undefined ? "execute" : undefined);
  const mcp = antigravityMcpToolIdentity(toolCall);

  const sanitized = sanitizeAntigravityToolPayload({
    ...toolCall.data,
    ...(mcp !== undefined && rawInput !== undefined
      ? { rawInput: withoutToolSummary(rawInput) }
      : {}),
  });
  const data: Record<string, unknown> = isRecord(sanitized) ? sanitized : {};
  if (kind !== undefined) data.kind = kind;
  if (command !== undefined) data.command = command;
  if (nativeCwd !== undefined) data.cwd = boundAntigravityToolText(nativeCwd.trim());
  if (mcp !== undefined) data.mcp = mcp;
  if (kind === "execute") {
    data.item = {
      ...(isRecord(data.item) ? data.item : {}),
      ...(command !== undefined ? { command } : {}),
      ...(nativeCwd !== undefined ? { cwd: data.cwd } : {}),
      ...(output !== undefined ? { aggregatedOutput: boundAntigravityToolText(output) } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
    };
  }
  // agy reports run_command as completed even when the shell exits non-zero.
  const status =
    kind === "execute" &&
    toolCall.status === "completed" &&
    exitCode !== undefined &&
    exitCode !== 0
      ? "failed"
      : toolCall.status;
  return {
    ...toolCall,
    ...(kind !== undefined ? { kind } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(command !== undefined ? { command, detail: command } : {}),
    ...(toolCall.title !== undefined ? { title: boundAntigravityToolText(toolCall.title) } : {}),
    ...(command === undefined && toolCall.detail !== undefined
      ? { detail: boundAntigravityToolText(toolCall.detail) }
      : {}),
    data,
  };
}
