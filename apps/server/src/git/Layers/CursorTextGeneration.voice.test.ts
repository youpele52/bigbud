import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { buildDictationCleanupPrompt, buildSpokenSummaryPrompt } from "../Prompts.voice.ts";
import { TextGeneration } from "../Services/TextGeneration.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { makeCursorTextGenerationLive } from "./CursorTextGeneration.ts";
import { writeFakeCursorAgent } from "./CursorTextGeneration.test.fakeAgent.ts";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bigbud-cursor-voice-"));
  tempDirs.push(dir);
  const empty = fs.mkdtempSync(path.join(dir, "empty-"));
  const agent = writeFakeCursorAgent(dir, "voice");
  const layer = makeCursorTextGenerationLive({ timeoutMs: 30_000 }).pipe(
    Layer.provideMerge(
      ServerSettingsService.layerTest({ providers: { cursor: { binaryPath: agent.binaryPath } } }),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  return { agent, empty, layer };
}

const promptsOf = (requests: ReadonlyArray<{ method: string; params: any }>) =>
  requests
    .filter((request) => request.method === "session/prompt")
    .map((request) => request.params.prompt);

describe.skipIf(process.platform === "win32")("CursorTextGeneration voice", () => {
  it("summarizes in ask mode in the empty folder, sending only instructions and text", async () => {
    const { agent, empty, layer } = setup();
    const result = await Effect.runPromise(
      Effect.flatMap(TextGeneration, (textGeneration) =>
        textGeneration.generateSpokenSummary!({
          cwd: empty,
          text: "Reply text",
          modelSelection: { provider: "cursor", model: "default" },
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(result).toEqual({ summary: "Fake summary." });
    const requests = agent.readRequests();
    expect(requests.find((request) => request.method === "session/new")?.params.cwd).toBe(empty);
    // The runtime selects the read-only "ask" mode through the `mode` config option.
    expect(
      requests.find(
        (request) =>
          request.method === "session/set_config_option" && request.params.configId === "mode",
      )?.params.value,
    ).toBe("ask");
    expect(promptsOf(requests)).toEqual([
      [{ type: "text", text: buildSpokenSummaryPrompt("Reply text").prompt }],
    ]);
  });

  it("returns dictation cleanup drop IDs from the same structured runner", async () => {
    const { agent, empty, layer } = setup();
    const candidates = [{ id: 2, start: 0, end: 3 }];
    const result = await Effect.runPromise(
      Effect.flatMap(TextGeneration, (textGeneration) =>
        textGeneration.generateDictationCleanup!({
          cwd: empty,
          text: "go go",
          candidates,
          modelSelection: { provider: "cursor", model: "default" },
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(result).toEqual({ dropIds: [2] });
    expect(promptsOf(agent.readRequests())).toEqual([
      [{ type: "text", text: buildDictationCleanupPrompt("go go", candidates).prompt }],
    ]);
  });

  it("rejects a non-Cursor model selection without starting the agent", async () => {
    const { agent, empty, layer } = setup();
    const error = await Effect.runPromise(
      Effect.flatMap(TextGeneration, (textGeneration) =>
        textGeneration.generateSpokenSummary!({
          cwd: empty,
          text: "Reply text",
          modelSelection: { provider: "codex", model: "gpt" },
        }),
      ).pipe(Effect.flip, Effect.provide(layer)),
    );
    expect(error.detail).toBe("Invalid model selection.");
    expect(() => agent.readPids()).toThrow();
  });
});
