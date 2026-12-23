import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import type { NativeThreadTitleGenerationDeps } from "./ProviderNativeThreadTitleGeneration.ts";
import { generateCopilotThreadTitleNative } from "./ProviderNativeThreadTitleGeneration.ts";

const control = vi.hoisted(() => ({ error: new Error("unset"), stop: vi.fn(async () => []) }));
vi.mock("../../provider/Layers/Copilot/Runtime.client.ts", () => ({
  createLeasedCopilotClient: async () => ({
    // createSession auto-starts the runtime; the leased client maps a mismatch on that start.
    createSession: async () => {
      throw control.error;
    },
    stop: control.stop,
  }),
}));

const deps = {
  serverSettingsService: {
    getSettings: Effect.succeed({ providers: { copilot: { binaryPath: "copilot" } } }),
  },
} as unknown as NativeThreadTitleGenerationDeps;

const generate = () =>
  Effect.runPromise(
    generateCopilotThreadTitleNative(deps, {
      cwd: "/fixture",
      message: "Title",
      modelSelection: { provider: "copilot", model: "gpt-5.5" },
    }).pipe(Effect.flip),
  );

describe("Copilot native title generation failures", () => {
  it("surfaces an incompatible runtime with the shared message", async () => {
    control.error = new Error(INCOMPATIBLE_COPILOT_MESSAGE);
    expect((await generate()).detail).toBe(INCOMPATIBLE_COPILOT_MESSAGE);
    expect(control.stop).toHaveBeenCalled();
  });

  it("keeps other failures generic", async () => {
    control.error = new Error("private runtime diagnostic");
    expect((await generate()).detail).toBe("GitHub Copilot metadata generation failed.");
  });
});
