import { mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { afterEach, expect, it, vi } from "vitest";
import { makeTestSettings } from "../../ws/serverSettings.testing.ts";
import { makeMetadataExecutionIdentity } from "./ThreadMetadataGeneration.executionIdentity.ts";
import { evidenceFixture } from "./ThreadMetadataGeneration.identity.test-helpers.ts";

const selection = { provider: "ohMyPi", subProviderID: "openai", model: "gpt-5.4" } as const;
const config = {
  ...DEFAULT_SERVER_SETTINGS.providers.ohMyPi,
  enabled: true,
  binaryPath: process.execPath,
};
async function fixture(ohMyPi = config) {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    providers: { ...DEFAULT_SERVER_SETTINGS.providers, ohMyPi },
  };
  const identity = await Effect.runPromise(
    makeTestSettings(settings).pipe(
      Effect.flatMap(makeMetadataExecutionIdentity),
      Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => Effect.die("Unexpected subprocess")),
      ),
    ),
  );
  return { identity, settings };
}

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform === "win32")(
  "binds the local binary and rejects key rotation at admission",
  async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-synthetic");
    const { identity, settings } = await fixture();
    const { context } = evidenceFixture();
    const path = (await Effect.runPromise(identity.capture(selection, "local")))!;
    expect(path).toMatchObject({ selection, mode: "auxiliary" });
    expect(JSON.stringify(path)).not.toContain("sk-synthetic");
    expect(JSON.stringify(path)).not.toContain(process.execPath);
    expect(await Effect.runPromise(identity.providerSettings(context, path))).toEqual(
      settings.providers,
    );
    const claim = vi.fn();
    const admit = () =>
      Effect.runPromise(
        identity
          .withExecutionIdentity(context, path, { revision: 1, settings }, Effect.sync(claim))
          .pipe(Effect.result),
      );
    expect((await admit())._tag).toBe("Success");
    vi.stubEnv("OPENAI_API_KEY", "sk-rotated");
    expect(await Effect.runPromise(identity.providerSettings(context, path))).toBeNull();
    expect((await admit())._tag).toBe("Failure");
    expect(claim).toHaveBeenCalledOnce();
  },
);

it("declines unproven account, model, binary and execution scopes", async () => {
  vi.stubEnv("OPENAI_API_KEY", "sk-synthetic");
  const { identity } = await fixture();
  for (const subProviderID of ["", "openai-codex", "anthropic"]) {
    expect(
      await Effect.runPromise(identity.capture({ ...selection, subProviderID }, "local")),
    ).toBeNull();
  }
  expect(await Effect.runPromise(identity.capture(selection, "ssh:fixture"))).toBeNull();
  for (const override of [
    { enabled: false },
    { binaryPath: "./omp" },
    { customModels: [selection.model] },
  ]) {
    const other = await fixture({ ...config, ...override });
    expect(await Effect.runPromise(other.identity.capture(selection, "local"))).toBeNull();
  }
  vi.stubEnv("OPENAI_BASE_URL", "https://wrong.invalid");
  expect(await Effect.runPromise(identity.capture(selection, "local"))).toBeNull();
  vi.stubEnv("OPENAI_BASE_URL", undefined);
  vi.stubEnv("OPENAI_API_KEY", undefined);
  expect(await Effect.runPromise(identity.capture(selection, "local"))).toBeNull();
});

it.skipIf(process.platform === "win32")(
  "pins the default PATH command and rejects missing or relative resolution",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "omp-identity-"));
    try {
      await symlink(process.execPath, join(directory, "omp"));
      vi.stubEnv("OPENAI_API_KEY", "sk-synthetic");
      vi.stubEnv("PATH", directory);
      const { identity } = await fixture({ ...config, binaryPath: "omp" });
      const captured = await Effect.runPromise(identity.capture(selection, "local"));
      expect(captured).not.toBeNull();
      const { context } = evidenceFixture();
      vi.stubEnv("PATH", `.:${directory}`);
      expect(await Effect.runPromise(identity.providerSettings(context, captured!))).toBeNull();
      vi.stubEnv("PATH", directory);
      await rm(join(directory, "omp"));
      expect(await Effect.runPromise(identity.providerSettings(context, captured!))).toBeNull();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
