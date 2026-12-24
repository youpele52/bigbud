import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { makeBackgroundReviews } from "../ProviderService.backgroundReview.ts";
import { asThreadId, makeFakeCodexAdapter } from "../ProviderService.test.helpers.ts";
import { OH_MY_PI_PROVIDER_CAPABILITIES } from "./Composition.ts";

function fixture(enabled = true, output = "review") {
  const adapter = makeFakeCodexAdapter("ohMyPi");
  const review = vi.fn(() => Effect.succeed(output));
  const { run } = makeBackgroundReviews({
    isProviderComposed: () => true,
    getProviderCapabilities: () => OH_MY_PI_PROVIDER_CAPABILITIES,
    serverSettings: { getSettings: Effect.succeed({ providers: { ohMyPi: { enabled } } }) },
    registry: {
      listProviders: () => Effect.succeed(["ohMyPi"]),
      getByProvider: () => Effect.succeed({ ...adapter.adapter, runBackgroundReview: review }),
    },
  });
  const request = {
    ownerThreadId: asThreadId("review-owner"),
    jobId: "review-job",
    cwd: process.cwd(),
    input: "review fixture",
    modelSelection: { provider: "ohMyPi" as const, model: "fixture", subProviderID: "fixture" },
  };
  return { run, request, review, start: adapter.startSession };
}

describe("oh-my-pi background review admission", () => {
  it("routes an eligible local review without starting a tool-enabled session", async () => {
    const { run, request, review, start } = fixture();
    expect(await Effect.runPromise(run(request))).toBe("review");
    expect(review).toHaveBeenCalledWith(request);
    expect(start).not.toHaveBeenCalled();
  });
  it.each([
    { enabled: false, target: "local" },
    { enabled: true, target: "remote" },
  ])("rejects before dispatch: %o", async ({ enabled, target }) => {
    const { run, request, review } = fixture(enabled);
    await Effect.runPromise(
      Effect.flip(
        run({
          ...request,
          providerRuntimeExecutionTargetId: target,
          workspaceExecutionTargetId: target,
        }),
      ),
    );
    expect(review).not.toHaveBeenCalled();
  });
  it("rejects oversized responses even if a runner returns one", async () => {
    const { run, request } = fixture(true, "x".repeat(24001));
    const error = await Effect.runPromise(Effect.flip(run(request)));
    expect(error.message).toContain("24000");
  });
});
