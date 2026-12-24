import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { expect, it, vi } from "vitest";
import { CodexAppServerManager } from "../../../codex/codexAppServerManager.ts";
import { createCodexDestinationAdmission } from "../../../codex/codexAppServerManager.destination.ts";
import {
  qualifiedCodexSession,
  readIsolatedHome,
} from "../../../codex/codexAppServerManager.isolation.ts";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "../../../orchestration-tools/codexThreadDynamicTools.specs.ts";
import { admitWorkspaceTurn, startIsolatedSession } from "./Adapter.destination.ts";
import { FakeCodexManager } from "./Adapter.test.helpers.ts";

const threadId = ThreadId.make("remote-home-test");
const sessionEpoch = 3;
const target = "ssh:host=fixture.invalid&transport=agent";
const remoteHome = { executionTargetId: target, cwd: `/srv/remote-only/${randomUUID()}` };
const input = {
  threadId,
  sessionEpoch,
  providerRuntimeExecutionTargetId: "local",
  workspaceExecutionTargetId: target,
  ...remoteHome,
  runtimeMode: "approval-required" as const,
  modelSelection: { provider: "codex" as const, model: "gpt-5.5" },
};
const runtime = { threadId, endpoint: "http://127.0.0.1:1/v1", remoteHome };
const cli = process.env.BIGBUD_CODEX_SANDBOX_BINARY;

it("requires a revalidated managed home, matching thread and explicit local runtime before spawning", async () => {
  const manager = new FakeCodexManager();
  const { providerRuntimeExecutionTargetId: _provider, ...implicit } = input;
  const direct = "ssh:host=fixture.invalid&transport=direct-ssh";
  const noncanonical = `${remoteHome.cwd}/../escape`;
  for (const [session, host] of [
    [input, { threadId, endpoint: runtime.endpoint }],
    [input, { ...runtime, threadId: "other" }],
    [implicit, runtime],
    [{ ...input, providerRuntimeExecutionTargetId: target }, runtime],
    [{ ...input, workspaceExecutionTargetId: "local" }, runtime],
    [{ ...input, executionTargetId: "local" }, runtime],
    [{ ...input, cwd: "/other" }, runtime],
    [
      { ...input, cwd: noncanonical },
      { ...runtime, remoteHome: { ...remoteHome, cwd: noncanonical } },
    ],
    [
      { ...input, workspaceExecutionTargetId: direct, executionTargetId: direct },
      { ...runtime, remoteHome: { ...remoteHome, executionTargetId: direct } },
    ],
  ] as const)
    await expect(startIsolatedSession(manager, session, "codex", host)).rejects.toThrow(
      /no native fallback/,
    );
  expect(manager.startSessionImpl).not.toHaveBeenCalled();
});

// A real local app-server and a loopback Responses fixture. The remote path is
// deliberately nonexistent; no SSH client, remote connection or owner is started.
it.skipIf(!cli || process.platform !== "darwin" || process.arch !== "arm64")(
  "keeps verified remote home metadata out of the local runtime and restricts calls to admitted destinations",
  async () => {
    const bodies: string[] = [];
    const server = createServer(async (req, res) => {
      if (req.url !== "/v1/responses" || req.headers.authorization) return res.writeHead(403).end();
      let body = "";
      for await (const chunk of req) body += chunk;
      bodies.push(body);
      const item =
        bodies.length === 1
          ? {
              type: "function_call",
              namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
              name: "destination_read",
              arguments: JSON.stringify({ destinationId: "only-approved-file" }),
              call_id: "call_remote",
              id: "fc_remote",
            }
          : {
              type: "message",
              id: "msg_remote",
              role: "assistant",
              content: [{ type: "output_text", text: "done" }],
            };
      const response = {
        id: `resp_${bodies.length}`,
        object: "response",
        status: "completed",
        output: [item],
      };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of [
        { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
    const manager = new CodexAppServerManager();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const host = { ...runtime, endpoint: `http://127.0.0.1:${address.port}/v1` };
      const session = await startIsolatedSession(manager, input, cli!, host);
      expect(session).toMatchObject({
        threadId,
        sessionEpoch,
        providerRuntimeExecutionTargetId: "local",
        workspaceExecutionTargetId: target,
        ...remoteHome,
      });
      const context = qualifiedCodexSession(threadId, sessionEpoch)!;
      await expect(readIsolatedHome(threadId, sessionEpoch, { path: "control" })).rejects.toThrow();
      await expect(
        context.dynamicToolCallHandler!({
          namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
          tool: "home_read",
          arguments: { path: "control" },
          requestId: 1,
        }),
      ).rejects.toThrow(/unsupported/i);
      const admission = createCodexDestinationAdmission({
        backendId: "offline",
        threadId,
        sessionEpoch,
        grantRevision: 1,
        orchestrationTurnId: "verified",
      });
      const dispatch = vi.fn(async () => ({
        success: true,
        contentItems: [{ type: "inputText" as const, text: "authorized-result" }],
      }));
      const turn = { admission, dispatch };
      expect(() => admitWorkspaceTurn(input, turn, null, session)).toThrow();
      expect(() =>
        admitWorkspaceTurn(
          input,
          turn,
          { ...host, remoteHome: { ...remoteHome, cwd: "/other" } },
          session,
        ),
      ).toThrow();
      expect(() =>
        admitWorkspaceTurn({ ...input, sessionEpoch: 4 }, turn, host, session),
      ).toThrow();
      expect(dispatch).not.toHaveBeenCalled();
      await manager.sendTurn({
        threadId,
        input: "Read the authorized file",
        ...admitWorkspaceTurn(input, turn, host, session),
      });
      await vi.waitFor(() => expect(admission.signal.aborted).toBe(true), { timeout: 10000 });
      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body).not.toContain(remoteHome.cwd);
        expect(body).not.toContain(target);
        expect(body).not.toContain("home_read");
      }
      expect(bodies[1]).toContain("authorized-result");
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        admission,
        expect.objectContaining({
          tool: "destination_read",
          arguments: { destinationId: "only-approved-file" },
        }),
      );
    } finally {
      manager.stopAll();
      server.closeAllConnections();
      server.close();
    }
  },
);
