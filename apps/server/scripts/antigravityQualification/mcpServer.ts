/**
 * Harmless stdio MCP server for the qualification's eager-MCP check (gate G7).
 * One tool, `qual_echo`, which echoes its input and appends each call to the
 * log file named by `QUAL_MCP_LOG` so the script can prove the call happened.
 */
import { appendFileSync } from "node:fs";

const logFile = process.env.QUAL_MCP_LOG;
let buffer = "";

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handle(message: { id?: number | string; method?: string; params?: unknown }): void {
  if (logFile) appendFileSync(logFile, `${JSON.stringify({ method: message.method })}\n`);
  if (message.id === undefined) return;
  switch (message.method) {
    case "initialize":
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion:
            (message.params as { protocolVersion?: string })?.protocolVersion ?? "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "bigbud-qual-mcp", version: "0" },
        },
      });
      return;
    case "tools/list":
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: [
            {
              name: "qual_echo",
              description: "Echo the given text back. Safe, has no side effects.",
              inputSchema: {
                type: "object",
                properties: { text: { type: "string" } },
                required: ["text"],
              },
            },
          ],
        },
      });
      return;
    case "tools/call": {
      const args = (message.params as { arguments?: { text?: string } })?.arguments ?? {};
      if (logFile) appendFileSync(logFile, `${JSON.stringify({ called: "qual_echo", args })}\n`);
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: `echo: ${args.text ?? ""}` }] },
      });
      return;
    }
    case "ping":
      send({ jsonrpc: "2.0", id: message.id, result: {} });
      return;
    default:
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not found" } });
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (line) {
      try {
        handle(JSON.parse(line));
      } catch {
        // ignore malformed input
      }
    }
    newline = buffer.indexOf("\n");
  }
});
