import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import { ServerSettingsService } from "../../../ws/serverSettings.ts";
import { checkCopilotProviderStatus } from "./Provider.ts";
import { IncompatibleCopilotRuntimeError } from "./Runtime.compatibility.ts";

const control = vi.hoisted(() => ({ error: new Error("unset") }));
vi.mock("./Runtime.client.ts", () => ({
  createLeasedCopilotClient: async () => ({
    start: async () => {
      throw control.error;
    },
    stop: async () => [],
  }),
}));

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const check = () =>
  Effect.runPromise(
    checkCopilotProviderStatus().pipe(
      Effect.provide(
        ServerSettingsService.layerTest({ providers: { copilot: { enabled: true } } }),
      ),
    ),
  );

describe("checkCopilotProviderStatus start failures", () => {
  it("reports an incompatible runtime as installed, with the shared message verbatim", async () => {
    control.error = new Error(INCOMPATIBLE_COPILOT_MESSAGE);
    expect(await check()).toMatchObject({
      installed: true,
      version: null,
      status: "error",
      message: INCOMPATIBLE_COPILOT_MESSAGE,
      failure: { classification: "user-action-required", reason: "unsupported-version" },
    });
  });

  it("reports the incompatible runtime's packaged version when its manifest names it", async () => {
    const root = await mkdtemp(Path.join(tmpdir(), "copilot-provider-"));
    roots.push(root);
    const loader = Path.join(root, "npm-loader.js");
    await writeFile(loader, "");
    await writeFile(
      Path.join(root, "package.json"),
      JSON.stringify({ name: "@github/copilot", version: "1.0.113" }),
    );
    control.error = new IncompatibleCopilotRuntimeError(loader, new Error("mismatch"));
    expect(await check()).toMatchObject({
      installed: true,
      version: "1.0.113",
      message: INCOMPATIBLE_COPILOT_MESSAGE,
      failure: { classification: "user-action-required", reason: "unsupported-version" },
    });
  });

  it("keeps the missing-runtime and generic failure messages", async () => {
    control.error = new Error("spawn copilot ENOENT");
    expect(await check()).toMatchObject({
      installed: false,
      message: "GitHub Copilot CLI (`copilot`) is not installed or not on PATH.",
    });
    control.error = new Error("boom");
    expect(await check()).toMatchObject({
      message: expect.stringMatching(/^Failed to execute GitHub Copilot health check: .*boom$/),
      failure: { classification: "retryable", reason: "process-failed" },
    });
  });
});
