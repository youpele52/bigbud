import { randomUUID } from "node:crypto";
import { createSdkMcpServer, query, tool, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  dispatchCodexDestination,
  isolatedCodexSpecs,
} from "../../../orchestration-tools/codexThreadDynamicTools.destination.ts";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import {
  isolatedClaudeVersion,
  privateClaudeProcess,
  type ClaudeSandbox,
} from "./Adapter.destination.sandbox.ts";

interface IsolatedQuery {
  readonly sandbox: ClaudeSandbox;
  readonly threadId: ThreadId;
  readonly model: string;
  readonly prompt: string;
  readonly signal: AbortSignal;
  /** Runs once after the exact private CLI has acknowledged its server-chosen session ID. */
  readonly bind?: (nativeThreadId: string) => WorkspaceTurnValue;
}

const denied = () => ({
  isError: true,
  content: [{ type: "text" as const, text: "This destination operation is unavailable." }],
});

// One capability endpoint per SDK query. No listening MCP socket, bearer token,
// shared server, model-selected authority, or lookup by latest active turn.
export async function* isolatedClaudeQuery(input: IsolatedQuery): AsyncGenerator<SDKMessage> {
  input.signal.throwIfAborted();
  const sessionId = randomUUID();
  const abortController = new AbortController();
  const signal = AbortSignal.any([input.signal, abortController.signal]);
  const child = await privateClaudeProcess(input.sandbox, signal);
  let stream: ReturnType<typeof query> | undefined;
  let bound: WorkspaceTurnValue | undefined;
  let initialized = false;
  const retire = () => {
    const turn = bound;
    bound = undefined;
    abortController.abort();
    turn?.admission.revoke();
  };
  input.signal.addEventListener("abort", retire, { once: true });
  try {
    const specs = input.bind
      ? isolatedCodexSpecs().filter((spec) => spec.name.startsWith("destination_"))
      : [];
    const allowedTools = specs.map((spec) => `mcp__workspace__${spec.name}`);
    const tools = specs.map((spec) => {
      const shape: Record<string, z.ZodString> = {};
      for (const key of Object.keys(spec.inputSchema.properties as object)) shape[key] = z.string();
      return tool(
        spec.name,
        spec.description,
        shape,
        async (args, extra) => {
          const turn = bound;
          const meta = (extra as { _meta?: Record<string, unknown> } | undefined)?._meta;
          const id = meta?.["claudecode/toolUseId"];
          if (
            !turn ||
            !child.alive() ||
            typeof id !== "string" ||
            !id ||
            id.length > 256 ||
            turn.admission.signal.aborted
          )
            return denied();
          try {
            const result = await dispatchCodexDestination(
              input.threadId,
              {
                destinationAdmission: turn.admission,
                tool: spec.name,
                ...(spec.namespace ? { namespace: spec.namespace } : {}),
                requestId: JSON.stringify([sessionId, id]),
                arguments: args,
              },
              turn.dispatch,
            );
            if (turn !== bound || !child.alive() || turn.admission.signal.aborted) return denied();
            const content = result.contentItems.flatMap((item) =>
              item.type === "inputText" ? [{ type: "text" as const, text: item.text }] : [],
            );
            return { content, isError: !result.success };
          } catch {
            return denied();
          }
        },
        { alwaysLoad: true },
      );
    });
    signal.throwIfAborted();
    stream = query({
      prompt: input.prompt,
      options: {
        abortController,
        sessionId,
        model: input.model,
        cwd: child.cwd,
        env: child.env,
        pathToClaudeCodeExecutable: input.sandbox.binary,
        spawnClaudeCodeProcess: child.spawnClaudeCodeProcess,
        extraArgs: { bare: null, "disable-slash-commands": null },
        tools: [],
        settingSources: [],
        plugins: [],
        skills: [],
        enableFileCheckpointing: false,
        persistSession: false,
        strictMcpConfig: true,
        mcpServers: tools.length
          ? { workspace: createSdkMcpServer({ name: "workspace", tools }) }
          : {},
        permissionMode: "dontAsk",
        permissionPrompts: "none",
        allowedTools,
        systemPrompt:
          "Only use explicitly authorized destination tools. No native tools, shell, delegation, or fallback are available.",
        maxTurns: 32,
      },
    });
    for await (const message of stream) {
      signal.throwIfAborted();
      if ("session_id" in message && message.session_id !== sessionId)
        throw new Error("Foreign Claude session.");
      if (message.type === "system" && message.subtype === "init") {
        if (
          initialized ||
          message.session_id !== sessionId ||
          !child.alive() ||
          message.claude_code_version !== isolatedClaudeVersion ||
          message.cwd !== child.cwd ||
          message.permissionMode !== "dontAsk" ||
          message.model !== input.model ||
          message.tools.length !== allowedTools.length ||
          !allowedTools.every((name) => message.tools.includes(name)) ||
          message.mcp_servers.length !== (tools.length ? 1 : 0) ||
          message.mcp_servers.some(
            (server) =>
              server.name !== "workspace" ||
              server.source !== "sdk" ||
              server.status !== "connected",
          ) ||
          message.plugins.some((plugin) => plugin.path !== "builtin") ||
          message.skills.length ||
          message.slash_commands.length
        ) {
          throw new Error("Claude did not confirm the isolated tool boundary.");
        }
        initialized = true;
        bound = input.bind?.(sessionId);
        if (bound) {
          bound.admission.signal.throwIfAborted();
          bound.admission.signal.addEventListener("abort", retire, { once: true });
        }
      }
      if (!initialized) continue;
      if (message.type === "result") {
        retire();
        yield message;
        return;
      }
      yield message;
    }
    throw new Error("Isolated Claude stopped without a terminal result.");
  } finally {
    input.signal.removeEventListener("abort", retire);
    retire();
    try {
      stream?.close();
    } finally {
      await child.dispose();
    }
  }
}
