import type { CreateSessionOptions, PermissionRequest } from "@microsoft/copilot-sdk";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import type { NativeThreadTitleGenerationDeps } from "./ProviderNativeThreadTitleGeneration.ts";
import { generateCopilotThreadTitleNative } from "./ProviderNativeThreadTitleGeneration.ts";

const control = vi.hoisted(() => ({
  error: undefined as Error | undefined,
  options: [] as unknown[],
  disconnect: vi.fn(async () => {}),
  stop: vi.fn(async () => []),
}));
vi.mock("../../provider/Layers/Copilot/Runtime.client.ts", () => ({
  createLeasedCopilotClient: async () => ({
    // createSession auto-starts the runtime; the leased client maps a mismatch on that start.
    createSession: async (options: unknown) => {
      if (control.error) throw control.error;
      control.options.push(options);
      return {
        sendAndWait: async () => ({ data: { content: "Fixture title" } }),
        disconnect: control.disconnect,
      };
    },
    stop: control.stop,
  }),
}));

afterEach(() => {
  control.error = undefined;
  control.options = [];
});

const deps = {
  serverSettingsService: {
    getSettings: Effect.succeed({ providers: { copilot: { binaryPath: "copilot" } } }),
  },
} as unknown as NativeThreadTitleGenerationDeps;

const run = (options?: { readonly reasoningEffort: "high" }) =>
  generateCopilotThreadTitleNative(deps, {
    cwd: "/fixture",
    message: "Title",
    modelSelection: { provider: "copilot", model: "gpt-5.5", ...(options ? { options } : {}) },
  });

const generate = () => Effect.runPromise(run().pipe(Effect.flip));

describe("Copilot native title generation", () => {
  it("creates a tool-less, non-streaming session that denies every permission (SDK v2 shape)", async () => {
    const result = await Effect.runPromise(run({ reasoningEffort: "high" }));
    expect(result.title).toBe("Fixture title");
    const options = control.options[0] as CreateSessionOptions;
    expect(options.workingDirectory).toBe("/fixture");
    expect(options.model).toBe("gpt-5.5");
    expect(options.inference).toEqual({ reasoningEffort: "high" });
    expect(options.tools).toEqual({ availableTools: [] });
    expect(options.events).toEqual({ streaming: false });
    expect(options.systemMessage?.mode).toBe("replace");
    const onRequest = options.permissions?.onRequest;
    expect(onRequest).toBeTypeOf("function");
    expect(
      await onRequest?.({ kind: "read" } as PermissionRequest, { sessionId: "fixture" }),
    ).toEqual({ kind: "reject" });
    // No v1-shaped root options remain.
    for (const key of ["availableTools", "onPermissionRequest", "streaming", "reasoningEffort"]) {
      expect(options).not.toHaveProperty(key);
    }
    expect(control.disconnect).toHaveBeenCalled();
    expect(control.stop).toHaveBeenCalled();
  });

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
