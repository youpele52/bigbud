import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createFakeAcpSessionRuntime } from "../../acp/AcpSessionRuntime.test.helpers.ts";
import { discoverAntigravityModels } from "./Provider.discovery.ts";
import { buildAntigravityServerModels } from "./Provider.models.ts";

const base = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-disc-")));
afterAll(() => NodeFS.rmSync(base, { recursive: true, force: true }));

const SESSION = "33333333-3333-4333-8333-333333333333";
const LEVELS: Record<string, Array<string>> = { helium: ["low", "high"], hydrogen: ["medium"] };
const options = (current: string) =>
  [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: current,
      options: Object.keys(LEVELS).map((value) => ({ value, name: value })),
    },
    {
      id: "thought_level",
      name: "Thinking",
      category: "thought_level",
      type: "select",
      currentValue: LEVELS[current]![0],
      options: LEVELS[current]!.map((value) => ({ value, name: value })),
    },
  ] as Array<EffectAcpSchema.SessionConfigOption>;

describe("discoverAntigravityModels", () => {
  it("reads per-model levels in a probe directory, restores the model and cleans up", async () => {
    const profile = NodePath.join(base, "profile");
    const runtime = createFakeAcpSessionRuntime();
    const setConfigOption = vi.fn((_id: string, value: string | boolean) =>
      Effect.sync(() => {
        const app = NodePath.join(profile, "antigravity-acp");
        NodeFS.mkdirSync(NodePath.join(app, "conversations"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(app, "conversations", `${SESSION}.db`), "");
        return { configOptions: options(String(value)) };
      }),
    );
    let cwd: string | undefined;
    const makeRuntime = vi.fn((input: { cwd: string; mcpServers?: ReadonlyArray<unknown> }) => {
      cwd = input.cwd;
      expect(input.mcpServers).toEqual([]);
      return Effect.succeed({
        ...runtime,
        start: () =>
          Effect.succeed({
            sessionId: SESSION,
            initializeResult: {} as never,
            sessionSetupResult: { sessionId: SESSION, configOptions: options("helium") },
            modelConfigId: "model",
          }),
        setConfigOption: setConfigOption as never,
      });
    });
    const catalog = await Effect.runPromise(
      discoverAntigravityModels({
        binaryPath: "agy",
        profileDirectory: profile,
        childProcessSpawner: {} as never,
        userHome: NodePath.join(base, "home"),
        makeRuntime: makeRuntime as never,
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    const models = buildAntigravityServerModels(catalog);
    expect(
      models.map((model) => [
        model.slug,
        model.capabilities?.reasoningEffortLevels.map((l) => l.value),
      ]),
    ).toEqual([
      ["helium", ["low", "high"]],
      ["hydrogen", ["medium"]],
    ]);
    expect(setConfigOption.mock.calls.map((call) => call[1])).toEqual(["hydrogen", "helium"]);
    expect(cwd?.startsWith(NodePath.join(profile, "probes"))).toBe(true);
    expect(NodeFS.existsSync(cwd!)).toBe(false);
    expect(
      NodeFS.existsSync(
        NodePath.join(profile, "antigravity-acp", "conversations", `${SESSION}.db`),
      ),
    ).toBe(false);
  });
});
