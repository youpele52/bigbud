import { checkProposalObjectives } from "./Adapter.destination.worker.fixture.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeOfflineWorkspace } from "./Adapter.destination.fixture.ts";
import { Effect, Layer, ManagedRuntime } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import migrate from "../../../persistence/Migrations/200_WorkspaceTaskAccess.ts";
import * as NodeSqliteClient from "../../../persistence/NodeSqliteClient.ts";
import { RemoteAgentConnection } from "../../../remote-agent/remoteAgentConnection.ts";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { WorkspaceTurn } from "../../../workspace-access/WorkspaceTurn.ts";
import { CodexAdapter } from "../../Services/Codex/Adapter.ts";
import { makeCodexAdapterLive } from "./Adapter.ts";
import { providerSessionDirectoryTestLayer } from "./Adapter.test.helpers.ts";
import { once } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { expect, it, vi } from "vitest";
import { CodexAppServerManager } from "../../../codex/codexAppServerManager.ts";
import { createCodexDestinationAdmission } from "../../../codex/codexAppServerManager.destination.ts";
import { qualifiedCodexSession } from "../../../codex/codexAppServerManager.isolation.ts";
import { BIGBUD_ORCHESTRATION_NAMESPACE } from "../../../orchestration-tools/codexThreadDynamicTools.specs.ts";
import {
  CodexDestinationRuntime,
  admitWorkspaceTurn,
  isCodexDestinationSessionQualified,
  startIsolatedSession,
} from "./Adapter.destination.ts";

import { isolatedWorkerRuntime } from "../../../workspace-access/WorkspaceWorker.runtime.ts";
import { darwinPinnedArch } from "../../../workspace-access/WorkspaceNativeSandbox.darwin.ts";

// A macOS qualification run gives the runner's pinned, not-yet-qualified arch the qualified rules.
vi.mock("../../../workspace-access/WorkspaceNativeSandbox.darwin.ts", async (original) =>
  (
    await import("../../../workspace-access/WorkspaceNativeSandbox.darwin.fixture.ts")
  ).qualifyingDarwinSandbox(await original()),
);

const threadId = ThreadId.make("isolated-fixture");
const sessionEpoch = 5;
const issue = () =>
  createCodexDestinationAdmission({
    backendId: "offline",
    threadId,
    sessionEpoch,
    grantRevision: 1,
    orchestrationTurnId: "fixture",
  });
const cli = process.env.BIGBUD_CODEX_SANDBOX_BINARY;
const binaryPath = process.env.BIGBUD_TEST_AGENT_BINARY;

it("never arms an ordinary session or attempts to resume into a different runtime", async () => {
  const manager = new CodexAppServerManager();
  const input = { threadId, sessionEpoch, runtimeMode: "approval-required" as const };
  expect(() => admitWorkspaceTurn(input, { admission: issue(), dispatch: vi.fn() })).toThrow(
    /qualified/,
  );
  await expect(startIsolatedSession(manager, input, "codex", null)).rejects.toThrow(/fresh/);
  await expect(
    startIsolatedSession(manager, { ...input, resumeCursor: { threadId: "old" } }, "codex", {
      threadId,
      endpoint: "http://127.0.0.1:1/v1",
    }),
  ).rejects.toThrow(/fresh/);
  expect(manager.listSessions()).toEqual([]);
});

function toolOutput(body: string, call: number): string {
  const input = JSON.parse(body).input as Array<{
    type: string;
    call_id?: string;
    output?: unknown;
  }>;
  const output = input.find(
    (entry) => entry.type === "function_call_output" && entry.call_id === `call_${call}`,
  )?.output;
  const text = Array.isArray(output) ? output[0]?.text : output;
  return typeof text === "string" ? text : "";
}

// Real app-server, fake loopback Responses API. No model or credentials are required.
it.skipIf(!cli || !binaryPath || process.platform !== "darwin" || !darwinPinnedArch(process.arch))(
  "isolates native tools and dispatches only through authenticated dynamic calls",
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-loopback-")));
    const cwd = join(root, "project");
    mkdirSync(cwd);
    mkdirSync(join(cwd, ".codex"));
    writeFileSync(join(cwd, ".codex/config.toml"), "not valid TOML");
    writeFileSync(join(cwd, "control"), "project-text");
    const sibling = join(root, "target");
    writeFileSync(sibling, "outside-text");
    symlinkSync(sibling, join(cwd, "link"));
    const newLeaf = join(root, "new.txt");
    const prompt = `edit "${sibling}", create "${newLeaf}"`;
    const database = ManagedRuntime.make(NodeSqliteClient.layerMemory());
    const connection = RemoteAgentConnection.local({ binaryPath: binaryPath! });
    const read = { destinationId: "" };
    const proposal = { destinationId: "", expected: "", replacement: "review this" };
    const creation = { destinationId: "", content: "created" };
    const calls = [
      { name: "home_read", args: { path: "control" } },
      { name: "destination_read", args: { destinationId: "unapproved" } },
      { name: "destination_read", args: read },
      { name: "destination_propose", args: proposal },
      { name: "destination_create", args: { destinationId: "unapproved", content: "not allowed" } },
      { name: "destination_create", args: creation },
    ];
    const requests: string[] = [];
    const server = createServer(async (req, res) => {
      if (req.url !== "/v1/responses" || req.headers.authorization) {
        res.writeHead(403).end();
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push(body);
      const n = requests.length;
      const call = calls.shift();
      if (call?.name === "destination_propose") {
        const text = toolOutput(body, n - 1);
        if (text.startsWith("{")) proposal.expected = JSON.parse(text).version;
      }
      const item = call
        ? {
            type: "function_call",
            namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
            name: call.name,
            arguments: JSON.stringify(call.args),
            call_id: `call_${n}`,
            id: `fc_${n}`,
          }
        : {
            type: "message",
            id: `msg_${n}`,
            role: "assistant",
            content: [{ type: "output_text", text: "done" }],
          };
      res.writeHead(200, { "content-type": "text/event-stream" });
      const response = { id: `resp_${n}`, object: "response", status: "completed", output: [item] };
      for (const event of [
        { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response },
      ])
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
    const manager = new CodexAppServerManager();
    const services = ManagedRuntime.make(
      makeCodexAdapterLive({ manager }).pipe(
        Layer.provideMerge(ServerConfig.layerTest(root, root)),
        Layer.provideMerge(
          ServerSettingsService.layerTest({ providers: { codex: { binaryPath: cli! } } }),
        ),
        Layer.provideMerge(providerSessionDirectoryTestLayer),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const input = {
        threadId,
        sessionEpoch,
        cwd,
        runtimeMode: "approval-required" as const,
        modelSelection: { provider: "codex" as const, model: "gpt-5.5" },
      };
      const runtime = { threadId, endpoint: `http://127.0.0.1:${address.port}/v1` };
      const adapter = await services.runPromise(Effect.service(CodexAdapter));
      const start = (resumeCursor?: unknown) =>
        services.runPromise(
          adapter
            .startSession({ ...input, resumeCursor })
            .pipe(Effect.provideService(CodexDestinationRuntime, runtime)),
        );
      const first = await start();
      const stale = issue();
      const firstContext = qualifiedCodexSession(threadId, sessionEpoch)!;
      await services.runPromise(adapter.stopSession(threadId));
      expect(stale.signal.aborted).toBe(true);
      await expect(services.runPromise(adapter.startSession(input))).rejects.toThrow();
      const restored = await start(first.resumeCursor);
      expect(restored.resumeCursor).not.toEqual(first.resumeCursor);
      expect(restored.resumeCursor).toMatchObject({ isolatedCodex: true });
      await expect(
        firstContext.dynamicToolCallHandler!({
          namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
          tool: "home_read",
          arguments: { path: "control" },
          requestId: 1,
        }),
      ).rejects.toThrow(/stale/i);
      await expect(
        services.runPromise(
          adapter
            .sendTurn({ threadId, sessionEpoch, input: "stale" })
            .pipe(Effect.provideService(WorkspaceTurn, { admission: stale, dispatch: vi.fn() })),
        ),
      ).rejects.toThrow();
      expect(requests).toHaveLength(0);
      await services.runPromise(adapter.stopSession(threadId));
      const fresh = await start();
      expect(fresh.resumeCursor).not.toEqual(restored.resumeCursor);
      expect(fresh.resumeCursor).toMatchObject({ isolatedCodex: true });
      const ctx = qualifiedCodexSession(threadId, sessionEpoch)!;
      expect(ctx.session.cwd).toBe(cwd);
      expect(isCodexDestinationSessionQualified(threadId, sessionEpoch + 1)).toBe(false);
      const invoke = (tool: string, args: unknown) =>
        ctx.dynamicToolCallHandler!({
          namespace: BIGBUD_ORCHESTRATION_NAMESPACE,
          tool,
          arguments: args,
          requestId: 1,
        });
      for (const tool of [
        "destination_read",
        "destination_edit",
        "destination_propose",
        "computer_use",
        "browser",
        "create_thread",
        "shell",
        "peer",
      ])
        await expect(invoke(tool, {})).rejects.toThrow();
      for (const path of ["link", "../target", ".codex/config.toml"])
        await expect(invoke("home_read", { path })).rejects.toThrow();
      expect((await invoke("home_read", { path: "control" })).contentItems).toEqual([
        { type: "inputText", text: "project-text" },
      ]);
      const rpc = manager as unknown as {
        sendRequest: (context: typeof ctx, method: string, params: unknown) => Promise<unknown>;
      };
      for (const path of [sibling, join(cwd, ".codex/config.toml")])
        await expect(rpc.sendRequest(ctx, "fs/readFile", { path })).rejects.toThrow(
          /not permitted|denied/i,
        );
      await expect(
        rpc.sendRequest(ctx, "fs/writeFile", {
          path: sibling,
          dataBase64: Buffer.from("changed").toString("base64"),
        }),
      ).rejects.toThrow(/not permitted|denied/i);
      await expect(
        rpc.sendRequest(ctx, "command/exec", {
          command: ["/usr/bin/grep", "outside-text", sibling],
          sandboxPolicy: { type: "dangerFullAccess" },
        }),
      ).rejects.toThrow(/not permitted|denied/i);
      const sql = await database.runPromise(
        Effect.gen(function* () {
          const client = yield* SqlClient.SqlClient;
          yield* client`CREATE TABLE projection_threads(thread_id TEXT PRIMARY KEY,deleted_at TEXT)`;
          yield* client`INSERT INTO projection_threads VALUES (${threadId},NULL)`;
          yield* migrate;
          return client;
        }),
      );
      const { view, prepare } = await makeOfflineWorkspace(sql, connection, threadId, sessionEpoch);
      const send = async ({ turn, input }: Awaited<ReturnType<typeof prepare>>) => {
        await services.runPromise(
          adapter
            .sendTurn({ threadId, sessionEpoch, input })
            .pipe(
              Effect.provideService(WorkspaceTurn, turn),
              Effect.provideService(CodexDestinationRuntime, runtime),
            ),
        );
        await vi.waitFor(() => expect(turn.admission.signal.aborted).toBe(true), {
          timeout: 10000,
        });
      };
      const admitted = await prepare(prompt);
      read.destinationId = admitted.id("inspect");
      proposal.destinationId = admitted.id("propose");
      creation.destinationId = admitted.id("create");
      expect(proposal.destinationId).toBe(read.destinationId);
      await send(admitted);
      expect(requests).toHaveLength(7);
      const specs = JSON.stringify(JSON.parse(requests[0]!).tools);
      expect(specs).toContain("destination_create");
      expect(specs).toContain("destination_propose");
      expect(specs).toContain("Call destination_read first");
      expect(specs).toContain("does not write the original file");
      expect(specs).not.toMatch(/destination_edit|computer_use|browser|create_thread|peer|mcp__/);
      expect(requests[1]).toContain("project-text");
      expect(toolOutput(requests[2]!, 2)).toContain("No authorized file operation");
      expect(requests[2]).not.toContain("outside-text");
      expect(toolOutput(requests[3]!, 3)).toContain("outside-text");
      expect(proposal.expected).toBeTruthy();
      expect(toolOutput(requests[4]!, 4)).toContain("proposed");
      expect(toolOutput(requests[5]!, 5)).toContain("No authorized file operation");
      const snapshot = await Effect.runPromise(view.get({ threadId }));
      expect(snapshot.proposal).toMatchObject({
        path: sibling,
        original: "outside-text",
        replacement: "review this",
        version: proposal.expected,
      });
      expect(snapshot.activities.map((item) => [item.operation, item.status]).toSorted()).toEqual([
        ["create", "succeeded"],
        ["inspect", "succeeded"],
        ["propose", "succeeded"],
      ]);
      expect(readFileSync(sibling, "utf8")).toBe("outside-text");
      expect(readFileSync(newLeaf, "utf8")).toBe("created");
      // A later turn on the restored session gets new authority, never the previous file.
      const next = await prepare(`read "${newLeaf}"`);
      expect(next.turn.admission).not.toBe(admitted.turn.admission);
      calls.push(
        { name: "destination_read", args: read },
        { name: "destination_read", args: { destinationId: next.id("inspect") } },
      );
      await send(next);
      expect(toolOutput(requests[8]!, 8)).toContain("No authorized file operation");
      expect(toolOutput(requests[9]!, 9)).toContain("created");
      // A separate real worker process gets only its single assigned read, not
      // the parent tools, home files, history or prior grants.
      const worker = isolatedWorkerRuntime(threadId, sessionEpoch, runtime.endpoint);
      if (!worker) throw new Error(`Worker runtime unavailable: ${ctx.session.status}`);
      const assigned = vi.fn(async () => ({
        text: "worker-only fixture",
        version: "worker-version",
      }));
      calls.push({ name: "destination_read", args: { destinationId: "one-file" } });
      const report = await worker.run(
        {
          target: { cwd, model: input.modelSelection.model },
          guidance: "",
          objective: "inspect the assigned file",
          workerId: "worker-fixture",
          assignmentId: "job-1",
          backendId: "offline",
          revision: 1,
          destinationId: "one-file",
          check: async () => {},
          read: assigned,
        },
        AbortSignal.timeout(10000),
      );
      expect(report).toBe("done");
      expect(assigned).toHaveBeenCalledOnce();
      const workerTools = JSON.stringify(JSON.parse(requests[10]!).tools);
      expect(workerTools).toContain("destination_read");
      expect(workerTools).not.toMatch(
        /home_read|destination_propose|destination_copy|destination_create|destination_list/,
      );
      expect(requests[10]).not.toContain("outside-text");
      expect(requests[11]).toContain("worker-only fixture");
      await checkProposalObjectives(
        worker,
        cwd,
        input.modelSelection.model,
        assigned,
        proposal,
        (readCall, proposalCall) => calls.push(readCall, proposalCall),
        requests,
      );
      expect(readFileSync(sibling, "utf8")).toBe("outside-text");
    } finally {
      await services.dispose();
      await connection.closeConfirmed();
      await database.dispose();
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
    expect(isCodexDestinationSessionQualified(threadId, sessionEpoch)).toBe(false);
  },
);
