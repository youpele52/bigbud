import {
  matchesIsolatedHome,
  type CodexRemoteHome,
} from "./codexAppServerManager.isolation.home.ts";
import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import type { CodexSessionContext } from "./codexAppServerManager.types.ts";
import type { StartSessionOps } from "./codexAppServerManager.startSession.ts";
import { readString } from "./codexAppServerManager.protocol.ts";

// This is a separate, disposable process, never an override to the normal CLI environment.
// A nested Codex command sandbox is not an enforcement boundary. Deny child execution
// and expose only a private state directory. Even project .codex overrides are out of scope.
export const isolatedCodexVersion = "0.177.4";
export interface IsolatedCodex {
  /** Codex's home as the sandboxed process sees it. */
  readonly state: string;
  /** A host file the process must not reach, and how its refusal reads on this platform. */
  readonly probe: string;
  readonly probeDenied: RegExp;
  readonly localHome: { project: string; dev: number; ino: number } | undefined;
  readonly remoteHome: CodexRemoteHome | undefined;
  readonly lifetime: AbortController;
  readonly endpoint: string;
  readonly launch: {
    readonly command: string;
    readonly args: readonly string[];
    readonly binary: string;
  };
}
const isolated = new WeakMap<object, IsolatedCodex>();

const qualified = new Map<string, CodexSessionContext>();

export function isolatedRemoteHome(context: CodexSessionContext) {
  return isolated.get(context.child)?.remoteHome;
}

/** Records a launched isolated Codex process; only the spawn module calls this. */
export function registerIsolatedCodex(child: object, data: IsolatedCodex) {
  isolated.set(child, data);
}

/** The exact launch of an isolated Codex process: what was spawned and the pinned host binary. */
export function isolatedLaunch(context: CodexSessionContext) {
  return isolated.get(context.child)?.launch;
}

export function isolatedLifetime(context: CodexSessionContext | undefined) {
  return context && isolated.get(context.child)?.lifetime.signal;
}

export function releaseCodexIsolation(context: CodexSessionContext) {
  isolated.get(context.child)?.lifetime.abort();
  if (qualified.get(context.session.threadId) === context)
    qualified.delete(context.session.threadId);
}

export function isIsolatedCodex(context: CodexSessionContext) {
  return isolated.has(context.child);
}

export function qualifiedCodexSession(threadId: string, epoch: number, endpoint?: string) {
  const ctx = qualified.get(threadId);
  if (
    ctx &&
    (endpoint === undefined || isolated.get(ctx.child)?.endpoint === endpoint) &&
    !isolatedLifetime(ctx)?.aborted &&
    !ctx.stopping &&
    !ctx.child.killed &&
    ctx.child.exitCode === null &&
    ctx.child.signalCode === null &&
    ctx.session.sessionEpoch === epoch &&
    matchesIsolatedHome(ctx.session, isolatedRemoteHome(ctx)) &&
    (ctx.session.status === "ready" || ctx.session.status === "running")
  )
    return ctx;
  return undefined;
}

/** Probe the *actual* process before sending thread/start or any dynamic tool specs. */
export async function verifyCodexIsolation(
  context: CodexSessionContext,
  init: unknown,
  ops: StartSessionOps,
) {
  const data = isolated.get(context.child);
  if (
    !data ||
    !readString(init, "userAgent")?.includes(`/${isolatedCodexVersion} `) ||
    readString(init, "codexHome") !== data.state
  )
    throw new Error("Unqualified isolated Codex runtime.");
  const metadata = (path: string) =>
    ops.sendRequest<{ isDirectory: boolean }>(context, "fs/getMetadata", { path }, 5000);
  if (!(await metadata(data.state)).isDirectory) throw new Error("Codex home is unavailable.");
  const mcp = await ops.sendRequest<{ data: unknown[]; nextCursor?: string | null }>(
    context,
    "mcpServerStatus/list",
    { cursor: null, limit: 1, detail: "toolsAndAuthOnly" },
    5000,
  );
  if (!Array.isArray(mcp.data) || mcp.data.length || mcp.nextCursor)
    throw new Error("Isolated Codex cannot run MCP servers.");
  try {
    await metadata(data.probe);
  } catch (error) {
    if (
      error instanceof Error &&
      data.probeDenied.test(error.message) &&
      !context.stopping &&
      ops.sessions.get(context.session.threadId) === context
    ) {
      qualified.set(context.session.threadId, context);
      return;
    }
    throw error;
  }
  throw new Error("Codex failed its isolation probe. No thread started.");
}

export function isolatedCwd(context: CodexSessionContext) {
  return isolated.get(context.child)?.state;
}

// Darwin's O_NOFOLLOW_ANY (sys/fcntl.h) rejects symlinks at every path component.
// This is an exact, pinned read, not a file path handed to a native tool.
const noFollowAny = 0x20000000;
export async function readIsolatedHome(threadId: string, epoch: number, args: unknown) {
  const context = qualifiedCodexSession(threadId, epoch);
  const home = context && isolated.get(context.child)?.localHome;
  const name = readString(args, "path");
  if (
    !home ||
    !name ||
    !args ||
    Object.keys(args).length !== 1 ||
    name.includes("\0") ||
    name.split("/").some((part) => !part || part.startsWith("."))
  ) {
    throw new Error("Expected a relative home file path.");
  }
  const current = await stat(home.project);
  if (current.dev !== home.dev || current.ino !== home.ino)
    throw new Error("Project home changed.");
  const file = await open(
    join(home.project, name),
    noFollowAny | constants.O_RDONLY | constants.O_NONBLOCK,
  );
  try {
    const entry = await file.stat();
    const root = await stat(home.project);
    if (
      !entry.isFile() ||
      entry.nlink !== 1 ||
      entry.size > 524288 ||
      root.dev !== home.dev ||
      root.ino !== home.ino
    )
      throw new Error("Home file unavailable.");
    const buffer = Buffer.alloc(entry.size);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== entry.size || qualifiedCodexSession(threadId, epoch) !== context)
      throw new Error("Home file unavailable.");
    return {
      success: true,
      contentItems: [{ type: "inputText" as const, text: buffer.toString("utf8") }],
    };
  } finally {
    await file.close();
  }
}
