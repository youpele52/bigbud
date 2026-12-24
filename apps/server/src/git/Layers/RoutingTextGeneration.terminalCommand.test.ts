import { describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import {
  DEFAULT_SERVER_SETTINGS,
  TextGenerationError,
  type ModelSelection,
} from "@bigbud/contracts";

import type {
  TerminalCommandSuggestionGenerationInput,
  TextGenerationShape,
} from "../Services/TextGeneration.ts";
import type { ServerSettingsService } from "../../ws/serverSettings.ts";
import { makeInternalTextGenerationRouter } from "./RoutingTextGeneration.ts";

const unused = () => Effect.die("not used");
const base = {
  generateCommitMessage: unused,
  generatePrContent: unused,
  generateBranchName: unused,
  generateThreadTitle: unused,
  generateThreadElevatorSummary: unused,
  generatePromptSuggestion: unused,
} as unknown as TextGenerationShape;

function router(selection: ModelSelection | null, claudeFails = false) {
  const claude = vi.fn((input: TerminalCommandSuggestionGenerationInput) =>
    claudeFails
      ? Effect.fail(new TextGenerationError({ operation: "fixture", detail: "Rejected" }))
      : Effect.succeed({ command: `${input.context.line}kout` }),
  );
  const codex = vi.fn((input: TerminalCommandSuggestionGenerationInput) =>
    Effect.succeed({ command: `${input.context.line}k` }),
  );
  const routed = makeInternalTextGenerationRouter({
    codex: { ...base, generateTerminalCommandSuggestion: codex },
    claude: { ...base, generateTerminalCommandSuggestion: claude },
    // Cursor (Grok Build) keeps a session per request, so it has no implementation.
    cursor: base,
    serverSettingsService: {
      getSettings: Effect.succeed({
        ...DEFAULT_SERVER_SETTINGS,
        textGenerationModelSelection: selection,
      }),
    } as unknown as typeof ServerSettingsService.Service,
  });
  const input: TerminalCommandSuggestionGenerationInput = {
    cwd: "/empty",
    context: { line: "git chec", recentCommands: [], shell: "zsh", os: "macos" },
    modelSelection: { provider: "codex", model: "ignored" },
    successfulModelSelection: { provider: "codex", model: "last-successful" },
  };
  return { generate: () => routed.generateTerminalCommandSuggestion!(input), claude, codex };
}

describe("terminal command suggestion routing", () => {
  it("dispatches exactly the chosen model, never a last-successful fallback", async () => {
    const { generate, claude } = router({ provider: "claudeAgent", model: "claude-haiku-4-5" });
    expect(await Effect.runPromise(generate())).toMatchObject({ command: "git checkout" });
    expect(claude).toHaveBeenCalledTimes(1);
    expect(claude.mock.calls[0]?.[0].modelSelection).toEqual({
      provider: "claudeAgent",
      model: "claude-haiku-4-5",
    });
  });

  it("never falls back to the thread's last successful model when the chosen one fails", async () => {
    const { generate, claude, codex } = router(
      { provider: "claudeAgent", model: "claude-haiku-4-5" },
      true,
    );
    const exit = await Effect.runPromiseExit(generate());
    expect(exit._tag).toBe("Failure");
    expect(claude).toHaveBeenCalledTimes(1);
    expect(codex).not.toHaveBeenCalled();
  });

  it("fails for providers without the operation and when no model is chosen", async () => {
    for (const selection of [
      { provider: "cursor", model: "x" },
      { provider: "copilot", model: "x" },
      null,
    ] as Array<ModelSelection | null>) {
      const { generate, claude, codex } = router(selection);
      const exit = await Effect.runPromiseExit(generate());
      expect(exit._tag).toBe("Failure");
      expect(claude).not.toHaveBeenCalled();
      expect(codex).not.toHaveBeenCalled();
    }
  });
});
