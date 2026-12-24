import { describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import {
  DEFAULT_SERVER_SETTINGS,
  TextGenerationError,
  type ModelSelection,
} from "@bigbud/contracts";

import { makeInternalTextGenerationRouter } from "./RoutingTextGeneration.ts";
import type { TextGenerationShape } from "../Services/TextGeneration.ts";
import type { ServerSettingsService } from "../../ws/serverSettings.ts";

const operations = [
  "generateCommitMessage",
  "generatePrContent",
  "generateBranchName",
  "generateThreadTitle",
  "generateThreadElevatorSummary",
  "generatePromptSuggestion",
] as const;

const antigravity: ModelSelection = { provider: "antigravity", model: "gemini-3-pro" };

function fixture() {
  const generate = vi.fn(
    (_input: { modelSelection: ModelSelection }): Effect.Effect<never, TextGenerationError> =>
      Effect.die("no text-generation service may run for an Antigravity selection"),
  );
  const service = Object.fromEntries(
    operations.map((operation) => [operation, generate]),
  ) as unknown as TextGenerationShape;
  // Enabled, so the router reaches its provider dispatch instead of the disabled guard.
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    textGenerationModelSelection: antigravity,
    providers: {
      ...DEFAULT_SERVER_SETTINGS.providers,
      antigravity: { ...DEFAULT_SERVER_SETTINGS.providers.antigravity, enabled: true },
    },
  };
  const router = makeInternalTextGenerationRouter({
    codex: service,
    claude: service,
    cursor: service,
    serverSettingsService: {
      getSettings: Effect.succeed(settings),
    } as unknown as typeof ServerSettingsService.Service,
  });
  const input = {
    cwd: "/fixture",
    modelSelection: antigravity,
    successfulModelSelection: antigravity,
    message: "Message",
    transcript: "Transcript",
    branch: "branch",
    stagedSummary: "Changes",
    stagedPatch: "Patch",
    baseBranch: "main",
    headBranch: "feature",
    commitSummary: "Commit",
    diffSummary: "Diff",
    diffPatch: "Patch",
  };
  return { router, generate, input };
}

describe("internal text generation with an Antigravity selection", () => {
  it.each(operations)("%s returns unsupported without dispatching", async (operation) => {
    const test = fixture();
    const run = test.router[operation] as (
      input: never,
    ) => Effect.Effect<unknown, TextGenerationError>;
    const error = await Effect.runPromise(run(test.input as never).pipe(Effect.flip));
    expect(error).toBeInstanceOf(TextGenerationError);
    expect(error.detail).toContain("Provider 'antigravity' does not support");
    expect(test.generate).not.toHaveBeenCalled();
  });
});
