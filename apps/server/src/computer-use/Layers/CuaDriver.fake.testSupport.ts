import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CUA_DRIVER_REQUIRED_TOOLS } from "@bigbud/shared/cua-driver/policy";
import { expect } from "vitest";

export interface FakeCuaDriverOptions {
  /** `tools/list` result file (for example a captured release fixture) for strict handshakes. */
  readonly toolsListFile?: string;
  /** A proxy started for this endpoint advertises no tools, so strict inventory fails. */
  readonly failSocket?: string;
}

/**
 * A stand-in `cua-driver mcp` that logs every tools/call (and each `--socket` it was started
 * for) and never answers `hangTool`.
 */
const fakeDriverSource = (hangTool: string, options: FakeCuaDriverOptions) => `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { join, dirname } = require("node:path");
const log = join(dirname(process.argv[1]), "calls.log");
const toolsListFile = ${JSON.stringify(options.toolsListFile ?? null)};
const socket = process.argv.includes("--socket") ? process.argv[process.argv.indexOf("--socket") + 1] : null;
if (socket) appendFileSync(join(dirname(process.argv[1]), "sockets.log"), socket + "\\n");
const listed = toolsListFile
  ? JSON.parse(readFileSync(toolsListFile, "utf8")).tools
  : ${JSON.stringify(CUA_DRIVER_REQUIRED_TOOLS.map((name) => ({ name })))};
const tools = socket !== null && socket === ${JSON.stringify(options.failSocket ?? null)} ? [] : listed;
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf("\\n"); end !== -1; end = buffer.indexOf("\\n")) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
    if (message.method === "initialize") reply(toolsListFile ? { protocolVersion: "2025-06-18" } : {});
    if (message.method === "tools/list") reply({ tools });
    if (message.method === "tools/call") {
      appendFileSync(log, message.params.name + "\\n");
      if (message.params.name !== ${JSON.stringify(hangTool)}) reply({ content: [{ type: "text", text: "ok" }] });
    }
  }
});
`;

/** Points `BIGBUD_CUA_DRIVER_PATH` at a fake stdio driver; `restore` undoes it. */
export function installFakeCuaDriver(hangTool: string, options: FakeCuaDriverOptions = {}) {
  const savedEnv = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "cua-fake-"));
  const script = join(dir, "cua-driver.cjs");
  writeFileSync(script, fakeDriverSource(hangTool, options));
  chmodSync(script, 0o755);
  process.env.BIGBUD_CUA_DRIVER_PATH = script;
  delete process.env.BIGBUD_CUA_ENDPOINT;
  delete process.env.BIGBUD_CUA_DRIVER_SOCKET;
  const calls = (): string[] => {
    try {
      return readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  const sockets = (): string[] => {
    try {
      return readFileSync(join(dir, "sockets.log"), "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return {
    dir,
    calls,
    sockets,
    waitForCall: async (name: string) => {
      for (let attempt = 0; attempt < 200 && !calls().includes(name); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(calls()).toContain(name);
    },
    restore: () => {
      process.env = { ...savedEnv };
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
