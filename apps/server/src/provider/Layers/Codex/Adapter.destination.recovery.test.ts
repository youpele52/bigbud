import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect, Option } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { CodexAppServerManager } from "../../../codex/codexAppServerManager.ts";
import { resolveIsolatedCodexBinary } from "../../../codex/codexAppServerManager.isolation.binary.ts";
import { qualifiedCodexSession } from "../../../codex/codexAppServerManager.isolation.ts";
import { ProviderSessionDirectory } from "../../Services/ProviderSessionDirectory.ts";
import {
  CodexDestinationRuntime,
  admitWorkspaceTurn,
  makeIsolatedStart,
} from "./Adapter.destination.ts";
import { FakeCodexManager, providerSessionDirectoryTestLayer } from "./Adapter.test.helpers.ts";
import { darwinPinnedArch } from "../../../workspace-access/WorkspaceNativeSandbox.darwin.ts";

// A macOS qualification run gives the runner's pinned, not-yet-qualified arch the qualified rules.
vi.mock("../../../workspace-access/WorkspaceNativeSandbox.darwin.ts", async (original) =>
  (
    await import("../../../workspace-access/WorkspaceNativeSandbox.darwin.fixture.ts")
  ).qualifyingDarwinSandbox(await original()),
);

const threadId = ThreadId.make("isolated-restart");
const runtime = { threadId, endpoint: "http://127.0.0.1:1/v1" };
const input = { threadId, sessionEpoch: 4, runtimeMode: "approval-required" as const };
const cli = process.env.BIGBUD_CODEX_SANDBOX_BINARY;
const marker = { isolatedCodex: true, threadId: "previous-native" };
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

async function recover(manager: CodexAppServerManager, resumeCursor: unknown) {
  const directory = await Effect.runPromise(
    Effect.service(ProviderSessionDirectory).pipe(
      Effect.provide(providerSessionDirectoryTestLayer),
    ),
  );
  return makeIsolatedStart(manager, {
    ...directory,
    getBinding: () =>
      Effect.succeed(Option.some({ threadId, provider: "codex" as const, resumeCursor })),
  });
}

it("requires host opt-in even when a fresh retry drops a persisted isolation cursor", async () => {
  const manager = new FakeCodexManager();
  const start = await recover(manager, marker);
  await expect(Effect.runPromise(start(input, "codex"))).rejects.toThrow();
  expect(manager.startSessionImpl).not.toHaveBeenCalled();
  expect(() => admitWorkspaceTurn(input, null, runtime)).toThrow(/cannot fall back/);
});

it("does not migrate a persisted native session, even on a cursorless host retry", async () => {
  const manager = new FakeCodexManager();
  const start = await recover(manager, { threadId: "native" });
  await expect(
    Effect.runPromise(
      start(input, "codex").pipe(Effect.provideService(CodexDestinationRuntime, runtime)),
    ),
  ).rejects.toThrow();
  expect(manager.startSessionImpl).not.toHaveBeenCalled();
});

// npm packages ship `bin/codex` today; older ones used `codex/codex`, still accepted.
function installation(layout: "bin/codex" | "codex/codex" = "bin/codex") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "codex-install-")));
  roots.push(root);
  const cwd = join(root, "project");
  mkdirSync(cwd);
  const wrapper = join(root, "node_modules/@openai/codex/bin/codex.js");
  mkdirSync(dirname(wrapper), { recursive: true });
  writeFileSync(wrapper, "#!/usr/bin/env node\nthrow new Error('never execute the wrapper');\n", {
    mode: 0o755,
  });
  const executable = join(root, "codex");
  symlinkSync(wrapper, executable);
  const native = join(
    root,
    process.arch === "x64"
      ? `node_modules/@openai/codex-darwin-x64/vendor/x86_64-apple-darwin/${layout}`
      : `node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/${layout}`,
  );
  mkdirSync(dirname(native), { recursive: true });
  return { cwd, executable, native };
}

it.skipIf(process.platform === "win32")(
  "rejects missing native payloads, scripts and project-local executables",
  () => {
    const { cwd, executable, native } = installation();
    expect(() => resolveIsolatedCodexBinary(executable, cwd)).toThrow(/native/);
    writeFileSync(native, "#!/bin/sh\nexit 0", { mode: 0o755 });
    expect(() => resolveIsolatedCodexBinary(executable, cwd)).toThrow(/native/);
    expect(() => resolveIsolatedCodexBinary("./codex", cwd)).toThrow(/native/);
  },
);

it.skipIf(!cli || process.platform !== "darwin" || !darwinPinnedArch(process.arch))(
  "requalifies a persisted isolated thread using the npm native payload, not its JS wrapper",
  async () => {
    const legacy = installation("codex/codex");
    symlinkSync(cli!, legacy.native);
    expect(resolveIsolatedCodexBinary(legacy.executable, legacy.cwd)).toBe(realpathSync(cli!));
    const { cwd, executable, native } = installation();
    symlinkSync(cli!, native);
    expect(resolveIsolatedCodexBinary(executable, cwd)).toBe(realpathSync(cli!));
    expect(() => resolveIsolatedCodexBinary(executable, dirname(realpathSync(cli!)))).toThrow(
      /native/,
    );
    const manager = new CodexAppServerManager();
    try {
      const start = await recover(manager, marker);
      const session = await Effect.runPromise(
        start({ ...input, cwd }, executable).pipe(
          Effect.provideService(CodexDestinationRuntime, runtime),
        ),
      );
      expect(session?.resumeCursor).toMatchObject({ isolatedCodex: true });
      expect(session?.resumeCursor).not.toEqual(marker);
      expect(qualifiedCodexSession(threadId, input.sessionEpoch)).toBeDefined();
      const replacement = await Effect.runPromise(
        start(
          { ...input, cwd, sessionEpoch: 5, resumeCursor: session?.resumeCursor },
          executable,
        ).pipe(Effect.provideService(CodexDestinationRuntime, runtime)),
      );
      expect(replacement?.resumeCursor).toMatchObject({ isolatedCodex: true });
      expect(qualifiedCodexSession(threadId, input.sessionEpoch)).toBeUndefined();
      expect(qualifiedCodexSession(threadId, 5)).toBeDefined();
    } finally {
      manager.stopAll();
    }
  },
);
