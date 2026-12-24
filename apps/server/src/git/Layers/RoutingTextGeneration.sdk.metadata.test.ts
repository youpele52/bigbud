import * as Effect from "effect/Effect";
import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import { TextGenerationError } from "@bigbud/contracts/workspace/git.errors.ts";
import { describe, expect, it, vi } from "vitest";
import { makeInternalTextGenerationRouter } from "./RoutingTextGeneration.ts";
import type { TextGenerationShape } from "../Services/TextGeneration.ts";
import type { ServerSettingsService } from "../../ws/serverSettings.ts";

const sdk = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../../provider/Layers/Copilot/Runtime.client.ts", () => ({
  createLeasedCopilotClient: sdk.create,
}));

const other = vi.fn(() => Effect.die("Unexpected provider"));
const service: TextGenerationShape = {
  generateThreadTitle: other,
  generateThreadElevatorSummary: other,
  generateCommitMessage: other,
  generateBranchName: other,
  generatePrContent: other,
  generatePromptSuggestion: other,
};

describe("Copilot auxiliary routing with real one-shot helpers", () => {
  for (const field of ["title", "summary"] as const) {
    const outcomes = [
      "success",
      "rejected",
      "uncertain",
      ...(field === "summary" ? (["invalid", "empty"] as const) : []),
      "client-start",
      "session-start",
      "cleanup-failed",
    ] as const;
    it.each(outcomes)(`${field}: %s`, async (outcome) => {
      const setupFailed = outcome === "client-start" || outcome === "session-start";
      const noSend = setupFailed || outcome === "rejected";
      const successful = outcome === "success" || outcome === "cleanup-failed";
      const text = "Repair durable metadata recovery";
      const structured = {
        [field]: outcome === "invalid" ? 42 : outcome === "empty" ? "" : text,
      };
      const send = vi.fn(async () => {
        if (outcome === "uncertain") throw new Error("private provider error");
        return {
          data: { content: field === "title" && successful ? text : JSON.stringify(structured) },
        };
      });
      const disconnect = vi.fn(async () => {
        if (outcome === "cleanup-failed") throw new Error("private cleanup failure");
      });
      const stop = vi.fn(async () => {
        if (outcome === "cleanup-failed") throw new Error("private cleanup failure");
        return [];
      });
      const createSession = vi.fn(async () => {
        if (outcome === "session-start") throw new Error("private setup failure");
        return { sendAndWait: send, disconnect };
      });
      sdk.create.mockReset();
      if (outcome === "client-start")
        sdk.create.mockRejectedValue(new Error("private startup failure"));
      else sdk.create.mockResolvedValue({ createSession, stop });
      const beforeDispatch = vi.fn(() =>
        outcome === "rejected"
          ? Effect.fail(
              new TextGenerationError({
                operation:
                  field === "title" ? "generateThreadTitle" : "generateThreadElevatorSummary",
                detail: "Stale",
                metadataOutcome: "unavailable",
              }),
            )
          : Effect.void,
      );
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providers: {
          ...DEFAULT_SERVER_SETTINGS.providers,
          copilot: { ...DEFAULT_SERVER_SETTINGS.providers.copilot, enabled: true },
        },
      };
      const router = makeInternalTextGenerationRouter({
        codex: service,
        claude: service,
        cursor: service,
        serverSettingsService: {
          getSettings: Effect.die("Unexpected mutable settings read"),
        } as unknown as typeof ServerSettingsService.Service,
      });
      const selection = {
        provider: "copilot" as const,
        model: "exact",
        options: { reasoningEffort: "high" as const },
      };
      const input = {
        cwd: "/fixture",
        modelSelection: selection,
        metadataAttempt: {
          selection,
          executionTarget: "local" as const,
          providerSettings: settings.providers,
          beforeDispatch,
        },
      };
      const generation: Effect.Effect<object, TextGenerationError> =
        field === "title"
          ? router.generateThreadTitle({ ...input, message: "Repair metadata" })
          : router.generateThreadElevatorSummary({ ...input, transcript: "Repair metadata" });
      const result = await Effect.runPromise(generation.pipe(Effect.result));
      expect(beforeDispatch).toHaveBeenCalledTimes(setupFailed ? 0 : 1);
      expect(other).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(noSend ? 0 : 1);
      if (successful) {
        expect(result._tag).toBe("Success");
        if (result._tag === "Success")
          expect(result.success).toMatchObject({
            [field]: text,
            actualModelSelection: input.modelSelection,
          });
      } else {
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.metadataOutcome).toBe(
            noSend ? "unavailable" : outcome === "uncertain" ? "uncertain" : "failed",
          );
      }
      expect(sdk.create).toHaveBeenCalledWith({
        binaryPath: "copilot",
        workingDirectory: "/fixture",
      });
      expect(createSession).toHaveBeenCalledTimes(outcome === "client-start" ? 0 : 1);
      if (outcome !== "client-start")
        expect(createSession).toHaveBeenCalledWith(
          expect.objectContaining({
            model: "exact",
            inference: { reasoningEffort: "high" },
            tools: { availableTools: [] },
          }),
        );
      if (!noSend)
        expect(send).toHaveBeenCalledWith(
          { prompt: expect.stringContaining("Repair metadata"), mode: "immediate" },
          60_000,
        );
      expect(disconnect).toHaveBeenCalledTimes(setupFailed ? 0 : 1);
      expect(stop).toHaveBeenCalledTimes(outcome === "client-start" ? 0 : 1);
    });
  }
});
