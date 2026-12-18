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

/** A thread recorded before the legacy OpenCode SDK was removed still carries this selection. */
const historicalOpencode: ModelSelection = {
  provider: "opencode",
  model: "anthropic/claude-sonnet-4",
  subProviderID: "anthropic",
};

function fixture(legacyEnabled: boolean) {
  const generate = vi.fn(
    (_input: { modelSelection: ModelSelection }): Effect.Effect<never, TextGenerationError> =>
      Effect.die("A historical OpenCode selection must not reach any generator"),
  );
  const service = {
    generateCommitMessage: generate,
    generatePrContent: generate,
    generateBranchName: generate,
    generateThreadTitle: generate,
    generateThreadElevatorSummary: generate,
    generatePromptSuggestion: generate,
  } as unknown as TextGenerationShape;
  const opencodeV2Title = vi.fn(generate);
  const opencodeV2Summary = vi.fn(generate);
  const router = makeInternalTextGenerationRouter({
    codex: service,
    claude: service,
    cursor: service,
    opencodeV2: {
      ...service,
      generateThreadTitle: opencodeV2Title,
      generateThreadElevatorSummary: opencodeV2Summary,
    } as unknown as TextGenerationShape,
    serverSettingsService: {
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        textGenerationModelSelection: null,
        providers: {
          ...DEFAULT_SERVER_SETTINGS.providers,
          // Stale settings may still mark the removed provider enabled; routing must still refuse it.
          opencode: { ...DEFAULT_SERVER_SETTINGS.providers.opencode, enabled: legacyEnabled },
          opencodeV2: { ...DEFAULT_SERVER_SETTINGS.providers.opencodeV2, enabled: true },
        },
      }),
    } as unknown as typeof ServerSettingsService.Service,
  });
  const input = {
    cwd: "/fixture",
    modelSelection: historicalOpencode,
    successfulModelSelection: historicalOpencode,
    message: "Message",
    transcript: "Transcript",
  };
  return { router, input, generate, opencodeV2Title, opencodeV2Summary };
}

describe("historical OpenCode selections in internal text generation", () => {
  it.each([true, false])(
    "fails title and summary generation without reaching OpenCode V2 (legacy enabled: %s)",
    async (legacyEnabled) => {
      const test = fixture(legacyEnabled);
      const titleError = await Effect.runPromise(
        test.router.generateThreadTitle(test.input).pipe(Effect.flip),
      );
      const summaryError = await Effect.runPromise(
        test.router.generateThreadElevatorSummary(test.input).pipe(Effect.flip),
      );
      for (const error of [titleError, summaryError]) {
        expect(error).toBeInstanceOf(TextGenerationError);
        expect(error.message).toContain("opencode");
      }
      if (legacyEnabled) {
        expect(titleError.message).toContain("does not support generateThreadTitle");
        expect(summaryError.message).toContain("does not support generateThreadElevatorSummary");
      }
      expect(test.opencodeV2Title).not.toHaveBeenCalled();
      expect(test.opencodeV2Summary).not.toHaveBeenCalled();
      expect(test.generate).not.toHaveBeenCalled();
    },
  );

  it("refuses a captured historical OpenCode metadata attempt at the qualification gate", async () => {
    const test = fixture(true);
    const fence = vi.fn(() => Effect.void);
    const error = await Effect.runPromise(
      test.router
        .generateThreadTitle({
          ...test.input,
          metadataAttempt: {
            selection: historicalOpencode,
            executionTarget: "local",
            providerSettings: {
              ...DEFAULT_SERVER_SETTINGS.providers,
              // Stale settings that still enable the removed provider must not qualify it.
              opencode: { ...DEFAULT_SERVER_SETTINGS.providers.opencode, enabled: true },
            },
            beforeDispatch: fence,
          },
        })
        .pipe(Effect.flip),
    );
    expect(error).toBeInstanceOf(TextGenerationError);
    expect(error.metadataOutcome).toBe("unavailable");
    expect(error.detail).toBe("This provider has not qualified exact metadata dispatch.");
    expect(fence).not.toHaveBeenCalled();
    expect(test.opencodeV2Title).not.toHaveBeenCalled();
    expect(test.generate).not.toHaveBeenCalled();
  });
});
