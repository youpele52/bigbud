import {
  DEFAULT_SERVER_SETTINGS,
  TextGenerationError,
  type ModelSelection,
} from "@bigbud/contracts";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";

import { DICTATION_CLEANUP_INSTRUCTIONS, SPOKEN_SUMMARY_INSTRUCTIONS } from "../Prompts.voice.ts";
import type { TextGenerationShape } from "../Services/TextGeneration.ts";
import type { ServerSettingsService } from "../../ws/serverSettings.ts";
import { makeInternalTextGenerationRouter } from "./RoutingTextGeneration.ts";
import { makeGenerateDictationCleanup, makeGenerateSpokenSummary } from "./TextGeneration.voice.ts";

const codex: ModelSelection = { provider: "codex", model: "set-model" };
const claude: ModelSelection = { provider: "claudeAgent", model: "default" };

it("sends only the fixed instructions and the text", async () => {
  const prompts: string[] = [];
  const summarize = makeGenerateSpokenSummary("codex", (args) => {
    prompts.push(args.prompt);
    return Effect.succeed({ summary: "  Done.  " });
  });
  const cleanup = makeGenerateDictationCleanup("codex", (args) => {
    prompts.push(args.prompt);
    return Effect.succeed({ dropIds: [1] });
  });
  const summary = await Effect.runPromise(
    summarize({ cwd: "/empty", text: "Reply text", modelSelection: codex }),
  );
  const edits = await Effect.runPromise(
    cleanup({
      cwd: "/empty",
      text: "go go",
      candidates: [{ id: 1, start: 0, end: 3 }],
      modelSelection: codex,
    }),
  );
  expect(summary).toEqual({ summary: "Done." });
  expect(edits).toEqual({ dropIds: [1] });
  expect(prompts[0]).toBe(
    `${SPOKEN_SUMMARY_INSTRUCTIONS}\nReturn a JSON object with key: summary.\n\n{"reply":"Reply text"}`,
  );
  expect(prompts[1]).toBe(
    `${DICTATION_CLEANUP_INSTRUCTIONS}\n\n{"text":"go go","candidates":[{"id":1,"start":0,"end":3}]}`,
  );
});

it("falls back to the next model when a summary is unusable or the provider lacks voice", async () => {
  const summaries = vi.fn((selection: ModelSelection) =>
    Effect.succeed({ summary: selection.provider === "codex" ? "**Markdown**" : "Plain recap." }),
  );
  const service = (provider: "codex" | "claudeAgent") =>
    ({
      generateSpokenSummary: makeGenerateSpokenSummary(provider, ({ modelSelection }) =>
        summaries(modelSelection),
      ),
    }) as unknown as TextGenerationShape;
  const router = makeInternalTextGenerationRouter({
    codex: service("codex"),
    claude: service("claudeAgent"),
    cursor: {} as TextGenerationShape,
    serverSettingsService: {
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        textGenerationModelSelection: codex,
      }),
    } as unknown as typeof ServerSettingsService.Service,
    recentModel: { get: Effect.succeed(claude), record: () => Effect.void },
  });
  const result = await Effect.runPromise(
    router.generateSpokenSummary!({ cwd: "/empty", text: "Reply", modelSelection: codex }),
  );
  expect(result.summary).toBe("Plain recap.");
  expect(summaries.mock.calls.map(([selection]) => selection.provider)).toEqual([
    "codex",
    "claudeAgent",
  ]);
  const empty = await Effect.runPromise(
    router.generateSpokenSummary!({ cwd: "/empty", text: " ", modelSelection: codex }).pipe(
      Effect.flip,
    ),
  );
  expect(empty).toBeInstanceOf(TextGenerationError);
  expect(summaries).toHaveBeenCalledTimes(2);
});
