/**
 * Fake Cursor `agent --trust acp` for text generation lifecycle tests: a real child process that
 * speaks just enough ACP (NDJSON JSON-RPC) and keeps a grandchild in its process group, standing
 * in for the MCP servers a real agent starts.
 *
 * @module CursorTextGeneration.test.fakeAgent
 */
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * `grok` answers like Grok Build 2.x: it lists only Grok models and rejects any other. `voice`
 * answers both voice operations' schemas.
 */
export type FakeCursorAgentMode = "ok" | "invalid-output" | "hang" | "grok" | "voice";

const AGENT_SOURCE = String.raw`
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [mode, pidFile] = process.argv.slice(2);
// Ignores SIGTERM, like Cursor's worker-server can: the release must escalate to SIGKILL.
const grandchild = spawn("sh", ["-c", "trap '' TERM; exec sleep 60"], { stdio: "ignore" });
writeFileSync(pidFile, process.pid + " " + grandchild.pid);

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const grokModels = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "grok-4.7-medium",
  options: [{ value: "grok-4.7-medium", name: "Grok 4.7" }],
};
const results = {
  initialize:
    mode === "grok"
      ? { protocolVersion: 1, authMethods: [{ id: "grok.com", name: "Grok" }] }
      : { protocolVersion: 1 },
  "session/new":
    mode === "grok"
      ? { sessionId: "fake-session", configOptions: [grokModels] }
      : { sessionId: "fake-session" },
  "session/set_mode": {},
  "session/set_config_option": { configOptions: [] },
};

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  appendFileSync(pidFile + ".requests", JSON.stringify({ method: message.method, params: message.params }) + "\n");
  const value = message.params?.value;
  if (mode === "grok" && message.method === "session/set_config_option" && value !== "grok-4.7-medium") {
    send({ id: message.id, error: { code: -32602, message: "Cannot use this model: " + value } });
    return;
  }
  if (message.method !== "session/prompt") {
    send({ id: message.id, result: results[message.method] ?? {} });
    return;
  }
  if (mode === "hang") return;
  const text =
    mode === "voice"
      ? JSON.stringify({ summary: " Fake summary. ", dropIds: [2] })
      : mode === "ok" || mode === "grok"
        ? JSON.stringify({ title: "Fake title" })
        : "not json";
  send({
    method: "session/update",
    params: {
      sessionId: "fake-session",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });
  send({ id: message.id, result: { stopReason: "end_turn" } });
});
`;

export interface FakeCursorAgent {
  /** Use as `providers.cursor.binaryPath`. */
  readonly binaryPath: string;
  /** Reads "<agent pid> <grandchild pid>" once the agent has started. */
  readonly readPids: () => { readonly agentPid: number; readonly grandchildPid: number };
  /** Every ACP request the agent received, in order. */
  readonly readRequests: () => ReadonlyArray<{ readonly method: string; readonly params: any }>;
}

export function writeFakeCursorAgent(dir: string, mode: FakeCursorAgentMode): FakeCursorAgent {
  const scriptPath = path.join(dir, "fake-cursor-agent.mjs");
  const pidFile = path.join(dir, "agent.pids");
  const binaryPath = path.join(dir, "agent");
  fs.writeFileSync(scriptPath, AGENT_SOURCE);
  fs.writeFileSync(
    binaryPath,
    // Answers bigbud's host probe (`--version`) like the legacy Cursor CLI or Grok Build does.
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${mode === "grok" ? "grok 2.0.25" : "2026.11.22-fake000"}; exit 0; fi\nexec "${process.execPath}" "${scriptPath}" ${mode} "${pidFile}"\n`,
    { mode: 0o755 },
  );
  return {
    binaryPath,
    readPids: () => {
      const [agentPid, grandchildPid] = fs.readFileSync(pidFile, "utf8").split(" ").map(Number);
      return { agentPid: agentPid!, grandchildPid: grandchildPid! };
    },
    readRequests: () =>
      fs
        .readFileSync(`${pidFile}.requests`, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}
