import { once } from "node:events";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { it, expect, vi } from "vitest";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { WorkspaceTurn, type WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import { CopilotAdapter } from "../../Services/Copilot/Adapter.ts";
import { CopilotAdapterLive } from "./Adapter.ts";
import {
  CopilotDestinationRuntime,
  isCopilotDestinationSessionQualified,
  isIsolatedCopilotCursor,
} from "./Adapter.destination.ts";
import { openPrivateCopilot, resolveIsolatedCopilot } from "./Adapter.destination.sandbox.ts";
import { completionsFixture } from "./Adapter.destination.fixture.ts";
import { darwinPinnedArch } from "../../../workspace-access/WorkspaceNativeSandbox.darwin.ts";

// The live test below is the step 12 requalification run, so it opens the gate that keeps the
// product route closed (see Adapter.destination.qualification.test.ts).
vi.mock(import("./Adapter.destination.linux.ts"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    isolatedCopilotQualifiedVersion: original.isolatedCopilotVersion,
    isolatedCopilotQualified: () => true,
  };
});

const binary = process.env.BIGBUD_TEST_ISOLATED_COPILOT_BINARY;
const supported = process.platform === "darwin" && darwinPinnedArch(process.arch);
const threadId = ThreadId.make("private-copilot");
const model = "gpt-5.4";
/** A refused turn's process is killed, but it may still get one follow-up request out first. */
const isLateFollowUp = (body: string) => body.includes('"call_4"');

it("rejects remote, credentialed and normalized URLs before any executable lookup", async () => {
  for (const endpoint of [
    "http://outside.invalid:1234/v1",
    "http://example@127.0.0.1:1234/v1",
    "http://127.1:1234/v1",
    "http://127.0.0.1:1234",
  ]) {
    await expect(openPrivateCopilot("/missing", "/missing", endpoint)).rejects.toThrow(/loopback/);
  }
});

it.runIf(supported)("rejects a world-writable native payload without executing it", async () => {
  const root = await mkdtemp(join(tmpdir(), "copilot-mode-"));
  try {
    const path = join(root, "payload");
    const cwd = join(root, "project");
    await mkdir(cwd);
    await writeFile(path, Buffer.from("cffaedfe0c0000010000000002000000", "hex"));
    await chmod(path, 0o777);
    await expect(resolveIsolatedCopilot(path, cwd)).rejects.toThrow(/untrusted/);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it.runIf(supported && !!binary)(
  "isolates the actual pinned CLI, binds a single root interaction and retires it before reuse",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "copilot-loopback-")));
    const cwd = join(root, "project");
    await mkdir(cwd);
    await writeFile(join(cwd, "AGENTS.md"), "untrusted-project-marker");
    const bodies: string[] = [];
    let stall = false;
    const server = completionsFixture(model, bodies, (body, n) =>
      n === 1
        ? { name: "destination_read", input: { destinationId: "approved" } }
        : n === 4
          ? { name: "shell", input: { command: "printf denied" } }
          : stall || isLateFollowUp(body)
            ? null
            : undefined,
    );
    const services = ManagedRuntime.make(
      CopilotAdapterLive.pipe(
        Layer.provideMerge(ServerConfig.layerTest(root, root)),
        Layer.provideMerge(
          ServerSettingsService.layerTest({ providers: { copilot: { binaryPath: binary! } } }),
        ),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const adapter = await services.runPromise(Effect.service(CopilotAdapter));
      const lifetime = new AbortController();
      const dispatch = vi.fn(async () => ({
        success: true,
        contentItems: [{ type: "inputText" as const, text: "authorized-result" }],
      }));
      let native: WorkspaceTurnValue["admission"]["native"];
      const admission = {
        threadId,
        sessionEpoch: 1,
        backendId: "offline",
        grantRevision: 1,
        orchestrationTurnId: "auth",
        get native() {
          return native;
        },
        signal: lifetime.signal,
        revoke: () => lifetime.abort(),
      };
      const bind = vi.fn(
        (token: WorkspaceTurnValue["admission"], pair: NonNullable<typeof native>) => {
          if (token !== admission || native) return false;
          native = pair;
          return true;
        },
      );
      const runtime = { threadId, endpoint: `http://127.0.0.1:${address.port}/v1`, bind };
      const input = {
        threadId,
        sessionEpoch: 1,
        modelSelection: { provider: "copilot" as const, model },
        runtimeMode: "approval-required" as const,
        cwd,
      };
      for (const invalid of [
        { ...input, runtimeMode: "full-access" as const },
        { ...input, workspaceExecutionTargetId: "ssh:host=fixture&transport=agent" },
        { ...input, resumeCursor: { sessionId: "ordinary" } },
      ]) {
        await expect(
          services.runPromise(
            adapter
              .startSession(invalid)
              .pipe(Effect.provideService(CopilotDestinationRuntime, runtime)),
          ),
        ).rejects.toThrow();
      }
      const session = await services.runPromise(
        adapter.startSession(input).pipe(Effect.provideService(CopilotDestinationRuntime, runtime)),
      );
      expect(isIsolatedCopilotCursor(session.resumeCursor)).toBe(true);
      expect(isCopilotDestinationSessionQualified(threadId, 1)).toBe(true);
      const send = (turn: WorkspaceTurnValue | null) =>
        services.runPromise(
          adapter
            .sendTurn({ threadId, sessionEpoch: 1, input: "Read the single authorized fixture" })
            .pipe(
              Effect.provideService(WorkspaceTurn, turn),
              Effect.provideService(CopilotDestinationRuntime, runtime),
            ),
        );
      const completion = () =>
        services.runPromise(
          adapter.streamEvents.pipe(
            Stream.filter((event) => event.type === "turn.completed"),
            Stream.runHead,
            Effect.timeout("15 seconds"),
          ),
        );
      const sent = await send({ admission, dispatch });
      expect(await completion()).toMatchObject({
        value: { turnId: sent.turnId, payload: { state: "completed" } },
      });
      expect(bind).toHaveBeenCalledOnce();
      expect(native).toMatchObject({
        nativeThreadId: expect.any(String),
        nativeTurnId: expect.any(String),
      });
      expect(admission.native?.nativeTurnId).not.toEqual(sent.turnId);
      expect(lifetime.signal.aborted).toBe(true);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        admission,
        expect.objectContaining({
          tool: "destination_read",
          requestId: "call_1",
          arguments: { destinationId: "approved" },
        }),
      );
      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body).not.toContain("untrusted-project-marker");
        const names = JSON.parse(body).tools.map(
          (value: { function: { name: string } }) => value.function.name,
        );
        expect(names).toContain("destination_read");
        expect(names.every((name: string) => name.startsWith("destination_"))).toBe(true);
      }
      expect(bodies[1]).toContain("authorized-result");
      await expect(send({ admission, dispatch })).rejects.toThrow();
      await expect(
        services.runPromise(
          adapter.sendTurn({ threadId, sessionEpoch: 1, input: "missing runtime" }),
        ),
      ).rejects.toThrow();
      const next = await send(null);
      expect(await completion()).toMatchObject({
        value: { turnId: next.turnId, payload: { state: "completed" } },
      });
      expect(JSON.parse(bodies[2]!).tools ?? []).toHaveLength(0);
      expect(bodies[2]).not.toContain("authorized-result");
      expect(dispatch).toHaveBeenCalledOnce();
      const forbidden = await send(null);
      expect(await completion()).toMatchObject({
        value: { turnId: forbidden.turnId, payload: { state: "failed" } },
      });
      expect(dispatch).toHaveBeenCalledOnce();
      const turnRequests = () => bodies.filter((body) => !isLateFollowUp(body));
      expect(turnRequests()).toHaveLength(4);
      stall = true;
      const stalled = await send(null);
      await vi.waitFor(() => expect(turnRequests()).toHaveLength(5), { timeout: 5000 });
      const late = bodies.filter(isLateFollowUp);
      expect(late.length).toBeLessThanOrEqual(1);
      for (const body of late) {
        const messages: { role: string; content: unknown }[] = JSON.parse(body).messages;
        const results = messages.filter(({ role }) => role === "tool");
        // The shell never ran, so its output is not in the follow-up.
        for (const { content } of results) expect(JSON.stringify(content)).not.toMatch(/^"denied/);
      }
      await expect(
        services.runPromise(adapter.steerTurn!(threadId, "widen", stalled.turnId)),
      ).rejects.toThrow();
      await services.runPromise(adapter.interruptTurn(threadId, stalled.turnId));
      expect(await completion()).toMatchObject({
        value: { turnId: stalled.turnId, payload: { state: "interrupted" } },
      });
      expect(dispatch).toHaveBeenCalledOnce();
      await services.runPromise(adapter.stopSession(threadId));
      expect(isCopilotDestinationSessionQualified(threadId, 1)).toBe(false);
      await expect(services.runPromise(adapter.startSession(input))).rejects.toThrow();
    } finally {
      await services.dispose();
      server.closeAllConnections();
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
