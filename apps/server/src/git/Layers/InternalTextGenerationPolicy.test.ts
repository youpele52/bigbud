import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { TextGenerationError, type ModelSelection } from "@bigbud/contracts";
import {
  internalTextGenerationCandidates,
  isNotModelFault,
  runInternalTextGeneration,
} from "./InternalTextGenerationPolicy.ts";
import { NO_TEXT_GENERATION_MODEL } from "./InternalTextGeneration.effective.ts";

const preference: ModelSelection = { provider: "codex", model: "explicit-model" };
const successful: ModelSelection = { provider: "claudeAgent", model: "successful-model" };
const failure = (detail = "Provider rejected the model") =>
  new TextGenerationError({ operation: "fixture", detail });

describe("internal text generation policy", () => {
  it.each(["invalid-input", "cancelled"] as const)(
    "honors typed %s failures without another provider call",
    async (kind) => {
      let calls = 0;
      await Effect.runPromise(
        runInternalTextGeneration({
          operation: "fixture",
          preference,
          successful,
          generate: () => {
            calls++;
            return Effect.fail(
              new TextGenerationError({ operation: "fixture", detail: "Request stopped", kind }),
            );
          },
        }).pipe(Effect.flip),
      );
      expect(calls).toBe(1);
    },
  );
  it("allows the successful pair to recover from an empty provider response", async () => {
    let calls = 0;
    const result = await Effect.runPromise(
      runInternalTextGeneration({
        operation: "fixture",
        preference,
        successful,
        generate: () =>
          ++calls === 1
            ? Effect.fail(failure("Provider returned empty output"))
            : Effect.succeed("Recovered"),
      }),
    );
    expect(result).toBe("Recovered");
    expect(calls).toBe(2);
  });
  it("orders the override before the actual successful thread pair", () => {
    expect(internalTextGenerationCandidates(preference, successful)).toEqual([
      preference,
      successful,
    ]);
  });
  it("has no candidate before any model succeeds", () => {
    expect(internalTextGenerationCandidates(null, null)).toEqual([]);
    expect(internalTextGenerationCandidates(null, successful)).toEqual([successful]);
  });
  it("does not retry the same pair with different reasoning options", () => {
    expect(
      internalTextGenerationCandidates(preference, {
        ...preference,
        options: { reasoningEffort: "high" },
      }),
    ).toEqual([preference]);
  });
  it("retains distinct sub-provider identities", () => {
    const first: ModelSelection = { provider: "opencode", model: "same", subProviderID: "a" };
    const second: ModelSelection = { provider: "opencode", model: "same", subProviderID: "b" };
    expect(internalTextGenerationCandidates(first, second)).toEqual([first, second]);
  });
  it("succeeds on the preferred pair without a fallback call", async () => {
    const seen: ModelSelection[] = [];
    const result = await Effect.runPromise(
      runInternalTextGeneration({
        operation: "fixture",
        preference,
        successful,
        generate: (selection) => {
          seen.push(selection);
          return Effect.succeed("preferred");
        },
      }),
    );
    expect(result).toBe("preferred");
    expect(seen).toEqual([preference]);
  });
  it("falls through across providers once, with exact model identities", async () => {
    const seen: ModelSelection[] = [];
    const result = await Effect.runPromise(
      runInternalTextGeneration({
        operation: "fixture",
        preference,
        successful,
        generate: (selection) => {
          seen.push(selection);
          return selection === preference ? Effect.fail(failure()) : Effect.succeed("fallback");
        },
      }),
    );
    expect(result).toBe("fallback");
    expect(seen).toEqual([preference, successful]);
  });
  it("stops after both authorized pairs fail", async () => {
    const seen: ModelSelection[] = [];
    await Effect.runPromise(
      runInternalTextGeneration({
        operation: "fixture",
        preference,
        successful,
        generate: (selection) => {
          seen.push(selection);
          return Effect.fail(failure());
        },
      }).pipe(Effect.flip),
    );
    expect(seen).toEqual([preference, successful]);
  });
  it.each(["Invalid input", "Input must provide a transcript", "Empty message"])(
    "does not fall through for %s",
    async (detail) => {
      const seen: ModelSelection[] = [];
      await Effect.runPromise(
        runInternalTextGeneration({
          operation: "fixture",
          preference,
          successful,
          generate: (selection) => {
            seen.push(selection);
            return Effect.fail(failure(detail));
          },
        }).pipe(Effect.flip),
      );
      expect(seen).toEqual([preference]);
    },
  );
  it("never falls through an interruption", async () => {
    const seen: ModelSelection[] = [];
    const exit = await Effect.runPromiseExit(
      runInternalTextGeneration({
        operation: "fixture",
        preference,
        successful,
        generate: (selection) => {
          seen.push(selection);
          return Effect.interrupt;
        },
      }),
    );
    expect(exit._tag).toBe("Failure");
    expect(seen).toEqual([preference]);
  });
  it("fails without calling any provider when no pair is authorized", async () => {
    let calls = 0;
    const error = await Effect.runPromise(
      runInternalTextGeneration({
        operation: "fixture",
        preference: null,
        generate: () => {
          calls++;
          return Effect.succeed("unexpected");
        },
      }).pipe(Effect.flip),
    );
    expect(error.detail).toBe(NO_TEXT_GENERATION_MODEL);
    expect(calls).toBe(0);
  });
  it("uses the recent success in any thread when no model is set, then the thread's", () => {
    const recent: ModelSelection = { provider: "cursor", model: "recent-model" };
    expect(internalTextGenerationCandidates(null, successful, recent)).toEqual([
      recent,
      successful,
    ]);
    expect(internalTextGenerationCandidates(preference, successful, recent)).toEqual([
      preference,
      recent,
      successful,
    ]);
    expect(internalTextGenerationCandidates(preference, preference, preference)).toEqual([
      preference,
    ]);
  });
  it("reports only a recovered failure of the set model", async () => {
    const recent: ModelSelection = { provider: "cursor", model: "recent-model" };
    const reports: unknown[] = [];
    const run = (
      fail: (selection: ModelSelection) => boolean,
      set: ModelSelection | null = preference,
    ) =>
      Effect.runPromise(
        runInternalTextGeneration({
          operation: "fixture",
          preference: set,
          successful,
          recent,
          generate: (selection) =>
            fail(selection) ? Effect.fail(failure()) : Effect.succeed(selection.model),
          onPreferenceFallback: (report) => Effect.sync(() => reports.push(report)),
        }).pipe(Effect.orElseSucceed(() => "failed")),
      );
    await expect(run((selection) => selection === preference)).resolves.toBe("recent-model");
    await expect(run(() => false)).resolves.toBe("explicit-model");
    await expect(run(() => true)).resolves.toBe("failed");
    await expect(run((selection) => selection !== successful, null)).resolves.toBe(
      "successful-model",
    );
    expect(reports).toEqual([{ failed: preference, used: recent, failure: failure() }]);
  });
  it("moves on from a model that hangs, leaving the last one uncapped", async () => {
    const calls: string[] = [];
    const result = await Effect.runPromise(
      runInternalTextGeneration({
        operation: "fixture",
        preference,
        successful,
        fallbackAfterMs: 20,
        generate: (selection) =>
          Effect.sync(() => calls.push(selection.model)).pipe(
            Effect.andThen(
              selection === preference
                ? Effect.never
                : Effect.sleep("40 millis").pipe(Effect.as(selection.model)),
            ),
          ),
      }),
    );
    expect(result).toBe("successful-model");
    expect(calls).toEqual(["explicit-model", "successful-model"]);
  });
  it("does not report a set model that was only slower than the fallback cap", async () => {
    const reports: unknown[] = [];
    const result = await Effect.runPromise(
      runInternalTextGeneration({
        operation: "fixture",
        preference,
        successful,
        fallbackAfterMs: 10,
        generate: (selection) =>
          selection === preference ? Effect.never : Effect.succeed(selection.model),
        onPreferenceFallback: (report) => Effect.sync(() => void reports.push(report)),
      }),
    );
    expect(result).toBe("successful-model");
    // The router skips reporting these; the policy still passes the failure through.
    expect(reports).toHaveLength(1);
    expect(isNotModelFault((reports[0] as { failure: TextGenerationError }).failure)).toBe(true);
  });
});
