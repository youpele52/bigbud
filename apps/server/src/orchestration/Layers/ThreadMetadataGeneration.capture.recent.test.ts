import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";

import { captureLifecycleTest } from "./ThreadMetadataGeneration.capture.test-helpers.ts";
import { loadMetadataContext } from "./ThreadMetadataGeneration.modelBinding.ts";

const operations = ["title", "summary"] as const;
const recent = { provider: "claudeAgent", model: "model-recent" } as const;

describe("durable metadata capture with the recent successful model", () => {
  it.each(operations)("uses the recent model at once for %s when none is set", (operation) =>
    captureLifecycleTest(operation, (f) =>
      Effect.gen(function* () {
        yield* f.settings.updateSettings({ textGenerationModelSelection: null });
        f.control.recent = recent;
        yield* f.request();
        const job = yield* f.open;
        const context = yield* loadMetadataContext(f.repository, job);
        expect(context.configuredPrimary).toBe(false);
        expect(context.threadPath?.selection).toEqual(recent);
        yield* f.service.step(job.jobId);
        yield* f.service.step(job.jobId);
        expect((yield* f.read(job.jobId)).state).toBe("completed");
        expect(f.control.calls).toEqual(["model-recent"]);
      }),
    ),
  );

  it.each(operations)(
    "keeps the set model first and the recent model as %s fallback",
    (operation) =>
      captureLifecycleTest(operation, (f) =>
        Effect.gen(function* () {
          f.control.recent = recent;
          yield* f.request();
          const context = yield* loadMetadataContext(f.repository, yield* f.open);
          expect(context.primaryPath?.selection).toEqual({ provider: "codex", model: "model-a" });
          expect(context.threadPath?.selection).toEqual(recent);
        }),
      ),
  );

  it("does not repeat the set model as its own fallback", () =>
    captureLifecycleTest("title", (f) =>
      Effect.gen(function* () {
        f.control.recent = { provider: "codex", model: "model-a" };
        yield* f.request();
        const context = yield* loadMetadataContext(f.repository, yield* f.open);
        expect(context.primaryPath?.selection.model).toBe("model-a");
        expect(context.threadPath).toBeNull();
      }),
    ));
});
