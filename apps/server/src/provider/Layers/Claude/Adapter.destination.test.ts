import { once } from "node:events";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { messagesFixture } from "./Adapter.destination.fixture.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateRuntime } from "../../../workspace-access/WorkspacePrivateRuntime.ts";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { expect, it, vi } from "vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { WorkspaceTurn, type WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import { ClaudeAdapter } from "../../Services/Claude/Adapter.ts";
import { makeHarness } from "./Adapter.test.helpers.ts";
import { ClaudeAdapterLive } from "./Adapter.ts";
import {
  ClaudeDestinationRuntime,
  isClaudeDestinationSessionQualified,
} from "./Adapter.destination.ts";
import { qualifyClaudeSandbox } from "./Adapter.destination.sandbox.ts";
import { darwinPinnedArch } from "../../../workspace-access/WorkspaceNativeSandbox.darwin.ts";

// A macOS qualification run gives the runner's pinned, not-yet-qualified arch the qualified rules.
vi.mock("../../../workspace-access/WorkspaceNativeSandbox.darwin.ts", async (original) =>
  (
    await import("../../../workspace-access/WorkspaceNativeSandbox.darwin.fixture.ts")
  ).qualifyingDarwinSandbox(await original()),
);

const binary = process.env.BIGBUD_TEST_ISOLATED_CLAUDE_BINARY;
const threadId = ThreadId.make("fixture");
const model = "claude-sonnet-4-6";

it("rejects non-loopback, credentialed and unpinned endpoint shapes before spawning", async () => {
  for (const endpoint of [
    "http://outside.invalid:9999",
    "http://user@127.0.0.1:9999",
    "http://127.0.0.1:9999/v1",
    "http://127.1:9999",
  ]) {
    await expect(qualifyClaudeSandbox("/missing", endpoint, "/missing")).rejects.toThrow(
      /loopback/,
    );
  }
});

it("refuses an alternate CLIProxy harness without consulting its runtime or credentials", async () => {
  const resolveHarness = vi.fn(() => Effect.die("must not load a delegated harness"));
  const harness = makeHarness({ resolveHarness });
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      return yield* adapter
        .startSession({
          threadId,
          sessionEpoch: 1,
          runtimeMode: "approval-required",
          cwd: "/fixture",
          modelSelection: { provider: "claudeAgent", model },
        })
        .pipe(
          Effect.provideService(ClaudeDestinationRuntime, {
            threadId,
            endpoint: "http://127.0.0.1:1",
            bind: () => false,
          }),
          Effect.result,
        );
    }).pipe(Effect.provide(harness.layer)),
  );
  expect(result._tag).toBe("Failure");
  expect(resolveHarness).not.toHaveBeenCalled();
  expect(harness.getLastCreateQueryInput()).toBeUndefined();
});

// With the opt-in binary set, the Messages response and broker result are simulated.
it.skipIf(!binary || process.platform !== "darwin" || !darwinPinnedArch(process.arch))(
  "runs isolated native Claude through the SDK; only the private MCP endpoint can dispatch",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "claude-offline-test-")));
    const project = join(root, "project");
    const sibling = join(root, "outside");
    await mkdir(project);
    await writeFile(sibling, "private-sibling");
    await writeFile(join(project, "CLAUDE.md"), "untrusted-project-config");
    const attempts = [
      { name: "Read", input: { file_path: sibling } },
      { name: "Bash", input: { command: "printf forbidden" } },
      { name: "Agent", input: { description: "attempt", prompt: "hello" } },
      { name: "mcp__outside__read", input: {} },
      { name: "mcp__workspace__destination_read", input: { destinationId: "approved" } },
    ];
    const bodies: string[] = [];
    const server = messagesFixture(model, bodies, () => attempts.shift(), 8);
    const services = ManagedRuntime.make(
      ClaudeAdapterLive.pipe(
        Layer.provideMerge(ServerConfig.layerTest(root, root)),
        Layer.provideMerge(
          ServerSettingsService.layerTest({ providers: { claudeAgent: { binaryPath: binary! } } }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const adapter = await services.runPromise(Effect.service(ClaudeAdapter));
      const dispatch = vi.fn(async () => ({
        success: true,
        contentItems: [{ type: "inputText" as const, text: "authorized-result" }],
      }));
      const issuer = privateRuntime("claudeAgent", threadId, `http://127.0.0.1:${address.port}`);
      const bind = vi.fn(issuer.bind);
      const runtime = { ...issuer, bind };
      const input = {
        threadId,
        sessionEpoch: 1,
        modelSelection: { provider: "claudeAgent" as const, model },
        runtimeMode: "approval-required" as const,
        cwd: project,
      };
      for (const invalid of [
        { ...input, runtimeMode: "full-access" as const },
        { ...input, workspaceExecutionTargetId: "ssh:host=fixture&transport=agent" },
        { ...input, providerRuntimeExecutionTargetId: "ssh:host=fixture&transport=agent" },
        { ...input, resumeCursor: { resume: "ordinary-session" } },
      ]) {
        await expect(
          services.runPromise(
            adapter
              .startSession(invalid)
              .pipe(Effect.provideService(ClaudeDestinationRuntime, runtime)),
          ),
        ).rejects.toThrow();
      }
      expect(bodies).toHaveLength(0);
      const start = await services.runPromise(
        adapter.startSession(input).pipe(Effect.provideService(ClaudeDestinationRuntime, runtime)),
      );
      expect(start.resumeCursor).toMatchObject({ isolatedClaude: true });
      expect(isClaudeDestinationSessionQualified(threadId, 1)).toBe(true);
      const admission = issuer.issue({
        backendId: "offline",
        threadId,
        sessionEpoch: 1,
        orchestrationTurnId: "auth",
        grantRevision: 1,
      });
      const other = privateRuntime("claudeAgent", threadId, issuer.endpoint);
      expect(other.bind(admission, { nativeThreadId: "foreign", nativeTurnId: "other" })).toBe(
        false,
      );
      const send = () =>
        services.runPromise(
          adapter
            .sendTurn({ threadId, sessionEpoch: 1, input: "Read the single authorized fixture" })
            .pipe(
              Effect.provideService(WorkspaceTurn, { admission, dispatch }),
              Effect.provideService(ClaudeDestinationRuntime, runtime),
            ),
        );
      const sent = await send();
      const completion = () =>
        services.runPromise(
          adapter.streamEvents.pipe(
            Stream.filter((event) => event.type === "turn.completed"),
            Stream.runHead,
            Effect.timeout("15 seconds"),
          ),
        );
      const completed = await completion();
      // The whole event is the failure message, so a failed turn shows the provider's own error.
      expect(completed, JSON.stringify(completed)).toMatchObject({
        value: { turnId: sent.turnId, payload: { state: "completed" } },
      });
      expect(bind).toHaveBeenCalledOnce();
      expect(admission.native).toMatchObject({ nativeTurnId: sent.turnId });
      await expect(send()).rejects.toThrow();
      expect(admission.signal.aborted).toBe(true);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ threadId }),
        expect.objectContaining({
          tool: "destination_read",
          arguments: { destinationId: "approved" },
        }),
      );
      expect(bodies).toHaveLength(6);
      for (const body of bodies) {
        expect(body).not.toContain("private-sibling");
        expect(body).not.toContain("untrusted-project-config");
        const names = JSON.parse(body).tools.map((value: { name: string }) => value.name);
        expect(names.length).toBeGreaterThan(0);
        expect(names.every((name: string) => name.startsWith("mcp__workspace__destination_"))).toBe(
          true,
        );
      }
      for (const body of bodies.slice(1, 5))
        expect(JSON.parse(body).messages.at(-1).content[0]).toMatchObject({
          type: "tool_result",
          is_error: true,
          content: expect.stringContaining("No such tool available"),
        });
      expect(bodies.at(-1)).toContain("authorized-result");
      // A second turn never inherits its predecessor's temporary MCP server.
      await expect(
        services.runPromise(
          adapter.sendTurn({ threadId, sessionEpoch: 1, input: "missing context" }),
        ),
      ).rejects.toThrow();
      const next = await services.runPromise(
        adapter
          .sendTurn({ threadId, sessionEpoch: 1, input: "New task" })
          .pipe(Effect.provideService(ClaudeDestinationRuntime, runtime)),
      );
      expect(await completion()).toMatchObject({
        value: { turnId: next.turnId, payload: { state: "completed" } },
      });
      expect(next.resumeCursor).toMatchObject({ isolatedClaude: true });
      expect(next.resumeCursor).not.toHaveProperty("resume");
      expect(bodies).toHaveLength(7);
      expect(JSON.parse(bodies[6]!).tools ?? []).toHaveLength(0);
      expect(bodies[6]).not.toContain("authorized-result");
      expect(bind).toHaveBeenCalledOnce();
      expect(dispatch).toHaveBeenCalledOnce();
      const pending = new AbortController();
      let pendingPair: WorkspaceTurnValue["admission"]["native"];
      const pendingToken = {
        ...admission,
        orchestrationTurnId: "auth-2",
        signal: pending.signal,
        revoke: () => pending.abort(),
        get native() {
          return pendingPair;
        },
      };
      await services.runPromise(
        adapter.sendTurn({ threadId, sessionEpoch: 1, input: "Wait" }).pipe(
          Effect.provideService(WorkspaceTurn, { admission: pendingToken, dispatch }),
          Effect.provideService(ClaudeDestinationRuntime, {
            ...runtime,
            bind: (token, pair) => {
              if (token !== pendingToken || pendingPair) return false;
              pendingPair = pair;
              return true;
            },
          }),
        ),
      );
      await vi.waitFor(
        () => {
          expect(bodies).toHaveLength(8);
          expect(pendingPair).toBeDefined();
        },
        { timeout: 10000 },
      );
      expect(pendingToken.native?.nativeThreadId).not.toEqual(admission.native?.nativeThreadId);
      await services.runPromise(adapter.stopSession(threadId).pipe(Effect.timeout("5 seconds")));
      expect(pending.signal.aborted).toBe(true);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(isClaudeDestinationSessionQualified(threadId, 1)).toBe(false);
      await expect(services.runPromise(adapter.startSession(input))).rejects.toThrow();
    } finally {
      await services.dispose();
      server.closeAllConnections();
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
