import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { afterAll, expect, it, vi } from "vitest";
import { ServerConfig } from "../../../startup/config.ts";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { WorkspaceTurn, type WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";
import { privateRuntime } from "../../../workspace-access/WorkspacePrivateRuntime.ts";
import { PiAdapter } from "../../Services/Pi/Adapter.ts";
import { completionsFixture } from "../Copilot/Adapter.destination.fixture.ts";
import { PiAdapterLive } from "./Adapter.ts";
import {
  PiDestinationRuntime,
  isIsolatedPiCursor,
  isPiDestinationSessionQualified,
} from "./Adapter.destination.ts";

const enabled =
  process.env.BIGBUD_TEST_PRIVATE_PI === "1" &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const threadId = ThreadId.make("private-pi-adapter");
const model = "fixture-model";
let root = "";
const services = ManagedRuntime.make(
  PiAdapterLive.pipe(
    Layer.provideMerge(ServerConfig.layerTest(tmpdir(), tmpdir())),
    Layer.provideMerge(ServerSettingsService.layerTest({})),
    Layer.provideMerge(NodeServices.layer),
  ),
);
afterAll(async () => {
  await services.dispose();
  if (root) await rm(root, { recursive: true, force: true });
});
const input = (cwd: string) => ({
  threadId,
  sessionEpoch: 1,
  modelSelection: { provider: "pi" as const, model },
  runtimeMode: "approval-required" as const,
  cwd,
});

it("refuses an isolated cursor, remote targets and unsafe model IDs without a private runtime", async () => {
  const adapter = await services.runPromise(Effect.service(PiAdapter));
  const runtime = { threadId, endpoint: "http://127.0.0.1:1", bind: () => false };
  const base = input("/fixture");
  await expect(
    services.runPromise(
      adapter.startSession({ ...base, resumeCursor: { threadId, isolatedPi: true } }),
    ),
  ).rejects.toThrow();
  for (const invalid of [
    { ...base, runtimeMode: "full-access" as const },
    { ...base, workspaceExecutionTargetId: "ssh:host=fixture&transport=agent" },
    { ...base, resumeCursor: { sessionId: "ordinary" } },
    { ...base, modelSelection: { provider: "pi" as const, model: "--flag value" } },
    { ...base, threadId: ThreadId.make("another-thread") },
  ]) {
    await expect(
      services.runPromise(
        adapter.startSession(invalid).pipe(Effect.provideService(PiDestinationRuntime, runtime)),
      ),
    ).rejects.toThrow();
  }
  expect(isPiDestinationSessionQualified(threadId, 1)).toBe(false);
});

it.runIf(enabled)(
  "binds exactly one admission, never reuses it and fails closed on undeclared tools",
  async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "pi-adapter-")));
    const cwd = join(root, "project");
    await mkdir(cwd);
    const bodies: string[] = [];
    const server = completionsFixture(
      model,
      bodies,
      (_body, n) =>
        n === 1
          ? { name: "destination_read", input: { destinationId: "approved" } }
          : n === 4
            ? { name: "bash", input: { command: "printf denied" } }
            : n === 5
              ? null
              : undefined,
      "Bearer offline-placeholder",
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture port");
      const endpoint = `http://127.0.0.1:${address.port}`;
      const adapter = await services.runPromise(Effect.service(PiAdapter));
      const runtime = privateRuntime("pi", threadId, endpoint);
      const session = await services.runPromise(
        adapter.startSession(input(cwd)).pipe(Effect.provideService(PiDestinationRuntime, runtime)),
      );
      expect(isIsolatedPiCursor(session.resumeCursor)).toBe(true);
      expect(isPiDestinationSessionQualified(threadId, 1)).toBe(true);
      const admission = runtime.issue({
        threadId,
        sessionEpoch: 1,
        backendId: "offline",
        grantRevision: 1,
        orchestrationTurnId: "auth",
      });
      expect(() => runtime.issue({ ...admission })).toThrow();
      const dispatch = vi.fn(async () => ({
        success: true,
        contentItems: [{ type: "inputText" as const, text: "authorized-result" }],
      }));
      const send = (turn: WorkspaceTurnValue | null, scoped = true) =>
        services.runPromise(
          adapter
            .sendTurn({ threadId, sessionEpoch: 1, input: "Read the single authorized fixture" })
            .pipe(
              Effect.provideService(WorkspaceTurn, turn),
              Effect.provideService(PiDestinationRuntime, scoped ? runtime : null),
            ),
        );
      const completion = () =>
        services.runPromise(
          adapter.streamEvents.pipe(
            Stream.filter((event) => event.type === "turn.completed"),
            Stream.runHead,
            Effect.timeout("20 seconds"),
          ),
        );
      const sent = await send({ admission, dispatch });
      expect(await completion()).toMatchObject({
        value: { turnId: sent.turnId, payload: { state: "completed" } },
      });
      expect(admission.native?.nativeTurnId).toMatch(/^[a-f0-9]{8}$/u);
      expect(admission.native?.nativeTurnId).not.toEqual(sent.turnId);
      expect(admission.signal.aborted).toBe(true);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        admission,
        expect.objectContaining({ tool: "destination_read", requestId: "call_1" }),
      );
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toContain("authorized-result");
      await expect(send({ admission, dispatch })).rejects.toThrow();
      await expect(send(null, false)).rejects.toThrow();
      const next = await send(null);
      expect(await completion()).toMatchObject({
        value: { turnId: next.turnId, payload: { state: "completed" } },
      });
      expect(JSON.parse(bodies[2]!).tools ?? []).toHaveLength(0);
      expect(bodies[2]).not.toContain("authorized-result");
      const forbidden = await send(null);
      expect(await completion()).toMatchObject({
        value: { turnId: forbidden.turnId, payload: { state: "failed" } },
      });
      expect(bodies).toHaveLength(4);
      const stalled = await send(null);
      await vi.waitFor(() => expect(bodies).toHaveLength(5), { timeout: 10000 });
      await expect(
        services.runPromise(adapter.steerTurn!(threadId, "widen", stalled.turnId)),
      ).rejects.toThrow();
      await services.runPromise(adapter.interruptTurn(threadId, stalled.turnId));
      expect(await completion()).toMatchObject({
        value: { turnId: stalled.turnId, payload: { state: "interrupted" } },
      });
      expect(dispatch).toHaveBeenCalledOnce();
      await services.runPromise(adapter.stopSession(threadId));
      expect(isPiDestinationSessionQualified(threadId, 1)).toBe(false);
      await expect(services.runPromise(adapter.startSession(input(cwd)))).rejects.toThrow();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  },
);
