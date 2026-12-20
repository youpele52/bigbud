import transfers from "../persistence/Migrations/202_WorkspaceTransfers.ts";
import tickets from "../persistence/Migrations/206_WorkspacePublicationTickets.ts";
import { messageEvent } from "../orchestration-tools/ThreadCoordinationConfirmation.test.helpers.ts";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Stream, Option } from "effect";
import { expect, it } from "vitest";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { ClaudeAdapterLive } from "../provider/Layers/Claude/Adapter.ts";
import { ClaudeAdapter } from "../provider/Services/Claude/Adapter.ts";
import { ClaudeDestinationRuntime } from "../provider/Layers/Claude/Adapter.destination.ts";
import { messagesFixture } from "../provider/Layers/Claude/Adapter.destination.fixture.ts";
import { ServerConfig } from "../startup/config.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { images, start, docker } from "./WorkspaceLinuxOwners.fixture.ts";
import { discoveryOwner } from "./WorkspaceDiscovery.test.helpers.ts";
import { compatibleIsolation } from "./WorkspacePrivateRuntime.ts";
import {
  makeWorkspaceIsolationSelection,
  WorkspaceIsolationSelection,
} from "./WorkspaceIsolationSelection.ts";
import { isolatedStart, prepareWorkspaceTurn } from "./WorkspaceTurnRuntime.ts";
import { thread } from "../orchestration/QueuedPromptPolicy.test.helpers.ts";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts/constants/project.constant.ts";
import { WorkspaceTurn } from "./WorkspaceTurn.ts";

import { CopilotAdapterLive } from "../provider/Layers/Copilot/Adapter.ts";
import { CopilotAdapter } from "../provider/Services/Copilot/Adapter.ts";
import { CopilotDestinationRuntime } from "../provider/Layers/Copilot/Adapter.destination.ts";
import { completionsFixture } from "../provider/Layers/Copilot/Adapter.destination.fixture.ts";
import { PiAdapterLive } from "../provider/Layers/Pi/Adapter.ts";
import { PiAdapter } from "../provider/Services/Pi/Adapter.ts";
import { PiDestinationRuntime } from "../provider/Layers/Pi/Adapter.destination.ts";
import { darwinPinnedArch } from "./WorkspaceNativeSandbox.darwin.ts";

// Pi has no configurable binary: it stages the pinned SDK under the host Node.
const binaries = {
  claudeAgent: process.env.BIGBUD_TEST_ISOLATED_CLAUDE_BINARY,
  copilot: process.env.BIGBUD_TEST_ISOLATED_COPILOT_BINARY,
  pi: process.env.BIGBUD_TEST_PRIVATE_PI === "1" ? "staged-sdk" : undefined,
};
const models = { claudeAgent: "claude-sonnet-4-6", copilot: "gpt-5.4", pi: "fixture-model" };

for (const provider of ["claudeAgent", "copilot", "pi"] as const) {
  const claude = provider === "claudeAgent";
  const binary = binaries[provider];
  const supported =
    binary &&
    process.env.BIGBUD_TEST_AGENT_BINARY &&
    process.platform === "darwin" &&
    darwinPinnedArch(process.arch);
  for (const operation of ["proposal", "folder", "create", "copy"])
    it
      .runIf(!!supported)
      .each([
        "desktop",
        ...(docker && images?.length === 2 && process.env.BIGBUD_TEST_SCOPED_LINUX_EDITOR
          ? operation === "copy"
            ? ["linux", "desktop-to-linux", "linux-to-desktop"]
            : ["linux"]
          : []),
      ])(
      `binds native ${provider} to a real %s owner ${operation} from Chats`,
      async (location) => {
        const model = models[provider];
        const prefix = claude ? "mcp__workspace__" : "";
        const bodies: string[] = [];
        const linux = location.startsWith("linux");
        const toLinux = location.endsWith("linux");
        let text = linux ? "fix /fixture/editor.ts on fixture" : "fix src/editor.ts in Wordsmith";
        let destinationId = "";
        let transferId = "";
        let file = "";
        const fixture = (body: string, n: number) => {
          if (operation === "copy")
            return n === 1
              ? { name: `${prefix}destination_copy`, input: { transferId } }
              : undefined;
          if (operation === "create")
            return n === 1
              ? {
                  name: `${prefix}destination_create`,
                  input: { destinationId, content: "created by fixture" },
                }
              : undefined;
          if (operation === "folder") {
            if (n === 1) return { name: `${prefix}destination_list`, input: { destinationId } };
            if (n === 2) {
              file =
                /"name":"editor\.ts","kind":"file","destinationId":"([^"]+)"/u.exec(
                  body.replaceAll('\\"', '"'),
                )?.[1] ?? "";
              return {
                name: `${prefix}destination_search`,
                input: { destinationId: file, literal: linux ? "fixed" : "smith" },
              };
            }
            if (n === 3)
              return {
                name: `${prefix}destination_check`,
                input: { destinationId: file, check: "bytes" },
              };
            return;
          }
          if (n === 1) return { name: `${prefix}destination_read`, input: { destinationId } };
          const expected = /"version":"([^"]+)"/u.exec(body.replaceAll('\\"', '"'))?.[1];
          if (n === 2 && expected)
            return {
              name: `${prefix}destination_propose`,
              input: { destinationId, expected, replacement: "preview" },
            };
          return undefined;
        };
        const server = claude
          ? messagesFixture(model, bodies, fixture)
          : completionsFixture(
              model,
              bodies,
              fixture,
              provider === "pi" ? "Bearer offline-placeholder" : "Bearer",
            );
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        try {
          const address = server.address();
          if (!address || typeof address === "string") throw new Error("missing fixture port");
          await Effect.runPromise(
            Effect.scoped(
              Effect.gen(function* () {
                const remote =
                  linux || toLinux
                    ? yield* Effect.acquireRelease(
                        Effect.promise(() =>
                          start(images![0]!, "ssh:host=fixture&transport=agent"),
                        ),
                        (reader) => Effect.promise(() => reader.connection.closeConfirmed()),
                      )
                    : undefined;
                const { root, event, coordinator, view, history } = yield* discoveryOwner(
                  "__chats__",
                  text,
                  "",
                  remote,
                );
                yield* transfers;
                yield* tickets;
                const source = linux ? "/fixture" : join(root, "Wordsmith", "src");
                const dest = toLinux ? "/scratch/new.txt" : join(root, "B", "new.txt");
                const host = linux ? " on fixture" : "";
                if (operation === "copy")
                  text = `copy "${source}/editor.ts"${host} to "${dest}"${toLinux ? " on fixture" : ""}`;
                if (operation === "create") text = `create "${dest}"${host}`;
                if (operation === "folder") text = `inspect folder "${source}"${host}`;
                history[0] = messageEvent({ ...event, sequence: 1, text });
                const { threadId } = event;
                const origin = `http://127.0.0.1:${address.port}`;
                const selection = makeWorkspaceIsolationSelection({
                  env: {
                    BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN: origin,
                    BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL: `${origin}/v1`,
                    BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN: origin,
                  },
                });
                expect(selection.select(threadId, true, provider)).toBe(true);
                const desktop = {
                  ...coordinator,
                  selection,
                  directory: { getBinding: () => Effect.succeed(Option.none()) },
                };
                const draft = thread({
                  id: threadId,
                  projectId: BUILT_IN_CHATS_PROJECT_ID,
                  session: null,
                  runtimeMode: "approval-required",
                  pendingTurnStart: {
                    messageId: event.messageId,
                    requestedSequence: 2,
                    requestedAt: new Date().toISOString(),
                  },
                });
                const runtime = yield* isolatedStart(draft, provider, "approval-required", desktop);
                if (!runtime || !("issue" in runtime)) throw new Error("missing private runtime");
                yield* Effect.gen(function* () {
                  const adapter = claude
                    ? yield* ClaudeAdapter
                    : provider === "pi"
                      ? yield* PiAdapter
                      : yield* CopilotAdapter;
                  expect(yield* compatibleIsolation(threadId, provider, undefined)).toBe(true);
                  const session = yield* adapter.startSession({
                    threadId,
                    sessionEpoch: 1,
                    runtimeMode: "approval-required",
                    modelSelection: { provider, model },
                    cwd: join(root, "B"),
                  });
                  const prepared = yield* prepareWorkspaceTurn(
                    desktop,
                    draft,
                    session,
                    1,
                    event.messageId,
                  );
                  if (!prepared?.turn) throw new Error(prepared?.notice ?? "No private admission");
                  if (operation === "copy")
                    transferId = /transferId (\S+) /u.exec(prepared.notice)?.[1] ?? "";
                  else
                    destinationId = /"destinationId":"([^"]+)"/u.exec(prepared.notice)?.[1] ?? "";
                  const sent = yield* adapter
                    .sendTurn({ threadId, sessionEpoch: 1, input: `${prepared.notice}\n\n${text}` })
                    .pipe(Effect.provideService(WorkspaceTurn, prepared.turn));
                  const end = yield* adapter.streamEvents.pipe(
                    Stream.filter((e) => e.type === "turn.completed"),
                    Stream.runHead,
                    Effect.timeout("20 seconds"),
                  );
                  expect(end).toMatchObject({
                    value: { turnId: sent.turnId, payload: { state: "completed" } },
                  });
                  expect(prepared.turn.admission.native?.nativeTurnId).toBeTruthy();
                  if (claude)
                    expect(prepared.turn.admission.native?.nativeTurnId).toBe(sent.turnId);
                  expect(prepared.turn.admission.signal.aborted).toBe(true);
                  const outputs = bodies.map((body) => body.replaceAll('\\"', '"'));
                  if (operation === "folder") {
                    expect(file, outputs[1]?.slice(-500)).toBeTruthy();
                    expect(outputs[2]).toContain(`"byteOffset":${linux ? 13 : 4}`);
                    const bytes = Number(
                      /"status":"succeeded","bytes":(\d+)/u.exec(outputs[3] ?? "")?.[1],
                    );
                    expect(linux ? [27, 28] : [9]).toContain(bytes);
                    expect(outputs.join("")).not.toContain(
                      linux ? "export const fixed = false;" : ".env",
                    );
                  } else if (operation === "copy" || operation === "create") {
                    expect(outputs).toHaveLength(2);
                    if (operation === "copy") {
                      expect(outputs[1]).toContain('"status":"copied"');
                      expect(outputs[1]).not.toContain("export const fixed = false;");
                    } else
                      expect(
                        (yield* view.get({ threadId })).activities.some(
                          (a) => a.status === "succeeded",
                        ),
                      ).toBe(true);
                    if (!toLinux)
                      expect((yield* Effect.promise(() => readFile(dest, "utf8"))).trimEnd()).toBe(
                        operation === "copy"
                          ? linux
                            ? "export const fixed = false;"
                            : "Wordsmith"
                          : "created by fixture",
                      );
                  } else {
                    expect(bodies).toHaveLength(3);
                    if (linux) {
                      expect(bodies[1]).toContain("export const fixed = false;");
                      expect((yield* view.get({ threadId })).proposals?.[0]?.hostIdentity).toBe(
                        remote!.owner.hostIdentity,
                      );
                    }
                    expect(
                      (yield* view.get({ threadId })).proposals?.map((p) => p.replacement),
                    ).toEqual(["preview"]);
                    expect(
                      yield* Effect.promise(() =>
                        readFile(join(root, "Wordsmith", "src", "editor.ts"), "utf8"),
                      ),
                    ).toBe("Wordsmith");
                  }
                  yield* adapter.stopSession(threadId);
                }).pipe(
                  Effect.provideService(WorkspaceIsolationSelection, selection),
                  Effect.provideService(ClaudeDestinationRuntime, claude ? runtime : null),
                  Effect.provideService(
                    CopilotDestinationRuntime,
                    provider === "copilot" ? runtime : null,
                  ),
                  Effect.provideService(PiDestinationRuntime, provider === "pi" ? runtime : null),
                  Effect.provide(
                    Layer.mergeAll(ClaudeAdapterLive, CopilotAdapterLive, PiAdapterLive).pipe(
                      Layer.provideMerge(ServerConfig.layerTest(root, root)),
                      Layer.provideMerge(
                        ServerSettingsService.layerTest({
                          providers:
                            provider === "pi" ? {} : { [provider]: { binaryPath: binary! } },
                        }),
                      ),
                      Layer.provideMerge(NodeServices.layer),
                    ),
                  ),
                );
              }),
            ).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
          );
        } finally {
          server.closeAllConnections();
          server.close();
        }
      },
    );
}
