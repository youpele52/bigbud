import { stat } from "node:fs/promises";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import { expect, it } from "vitest";

import { makeClaudeMaintenanceDecision } from "./Adapter.maintenanceDecision.ts";
import { FakeClaudeQuery } from "./Adapter.test.helpers.query.ts";

it("runs a structured decision with no tools or project context and uses structured_output", async () => {
  const query = new FakeClaudeQuery();
  const structured = { kind: "tool", tool: "verify_health", args: {} };
  query.emit({
    type: "result",
    subtype: "success",
    result: "not the structured result",
    structured_output: structured,
  } as SDKMessage);
  query.finish();
  let options: Record<string, unknown> | undefined;
  let cwd: string | undefined;
  const run = makeClaudeMaintenanceDecision({
    serverSettingsService: {
      getSettings: Effect.succeed({
        providers: { claudeAgent: { enabled: true, binaryPath: "claude-test" } },
      }) as never,
    },
    harness: { binaryPath: "claude-test" },
    createQuery: (input) => {
      options = input.options as unknown as Record<string, unknown>;
      cwd = String(input.options.cwd);
      return query;
    },
  });

  const output = await Effect.runPromise(
    run({
      repairJobId: "incident-test",
      modelSelection: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
      prompt: "Return one structured repair decision.",
    }),
  );
  expect(JSON.parse(output)).toEqual(structured);
  expect(options).toMatchObject({
    tools: [],
    mcpServers: {},
    settingSources: [],
    plugins: [],
    skills: [],
    persistSession: false,
    enableFileCheckpointing: false,
    maxTurns: 1,
    permissionMode: "dontAsk",
    strictMcpConfig: true,
    outputFormat: { type: "json_schema" },
  });
  expect(options).not.toHaveProperty("agents");
  expect(options).not.toHaveProperty("allowedTools");
  expect(options).not.toHaveProperty("fallbackModel");
  expect(options).not.toHaveProperty("resume");
  expect(options).not.toHaveProperty("continue");
  expect(cwd).toContain("bigbud-maintenance-empty-");
  expect(query.closeCalls).toBe(1);
  await expect(stat(cwd!)).rejects.toThrow();
});
