import { MessageId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Option from "effect/Option";
import type { ProviderRuntimeBinding } from "../provider/Services/ProviderSessionDirectory.ts";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vitest";
import { thread } from "../orchestration/QueuedPromptPolicy.test.helpers.ts";
import { CodexDestinationRuntime } from "../provider/Layers/Codex/Adapter.destination.ts";
import { isolatedStart, prepareWorkspaceTurn } from "./WorkspaceTurnRuntime.ts";

import { makeWorkspaceIsolationSelection } from "./WorkspaceIsolationSelection.ts";
const current = thread({ session: null, runtimeMode: "approval-required" });
const endpoint = "http://127.0.0.1:4455/v1";
afterEach(() => vi.unstubAllEnvs());
const privateFixtures = {
  claudeAgent: {
    prefix: "CLAUDE",
    key: "BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN",
    url: "http://127.0.0.1:4455",
    resumeCursor: { isolatedClaude: true },
    model: { provider: "claudeAgent", model: "claude-sonnet-4-6" },
  },
  copilot: {
    prefix: "COPILOT",
    key: "BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL",
    url: endpoint,
    resumeCursor: { isolatedCopilot: true },
    model: { provider: "copilot", model: "gpt-5.4" },
  },
  pi: {
    prefix: "PI",
    key: "BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN",
    url: "http://127.0.0.1:4455",
    resumeCursor: { isolatedPi: true },
    model: { provider: "pi", model: "fixture-model" },
  },
} as const;

it("does not alter ordinary turns or another thread on the same host", async () => {
  vi.stubEnv("BIGBUD_ISOLATED_CODEX_THREAD_ID", "other");
  vi.stubEnv("BIGBUD_ISOLATED_CODEX_RESPONSES_URL", endpoint);
  expect(await Effect.runPromise(isolatedStart(current, "codex", "approval-required"))).toBeNull();
  expect(
    await Effect.runPromise(prepareWorkspaceTurn(undefined, current, undefined, 0, undefined)),
  ).toBeNull();
});

it("only admits explicit loopback configuration for a fresh approval-required Codex thread", async () => {
  vi.stubEnv("BIGBUD_ISOLATED_CODEX_THREAD_ID", current.id);
  vi.stubEnv("BIGBUD_ISOLATED_CODEX_RESPONSES_URL", endpoint);
  expect(await Effect.runPromise(isolatedStart(current, "codex", "approval-required"))).toEqual({
    threadId: current.id,
    endpoint,
  });
  for (const [provider, mode] of [
    ["codex", "full-access"],
    ["codex", "auto-accept-edits"],
    ["cliProxy", "approval-required"],
  ] as const) {
    await Effect.runPromise(Effect.flip(isolatedStart(current, provider, mode)));
  }
  await Effect.runPromise(Effect.flip(isolatedStart(thread(), "codex", "approval-required")));
  for (const invalid of [
    "",
    "https://example.invalid/v1",
    "http://127.0.0.1:5000/v1?redirect=1",
    "http://localhost:5000/v1",
  ]) {
    vi.stubEnv("BIGBUD_ISOLATED_CODEX_RESPONSES_URL", invalid);
    await Effect.runPromise(Effect.flip(isolatedStart(current, "codex", "approval-required")));
  }
});

it("honors the selected draft only for the matching local first turn", async () => {
  vi.stubEnv("BIGBUD_ISOLATED_CODEX_THREAD_ID", undefined);
  const selection = makeWorkspaceIsolationSelection({
    platform: "darwin",
    arch: "arm64",
    env: { BIGBUD_ISOLATED_CODEX_RESPONSES_URL: endpoint },
  });
  const coordinator = {
    selection,
    directory: undefined,
    prepare: () => Effect.die("not a provider send"),
  };
  expect(selection.select(current.id, true)).toBe(true);
  for (const incompatible of [
    { ...current, workspaceExecutionTargetId: "ssh:host=remote" },
    { ...current, providerRuntimeExecutionTargetId: "ssh:host=remote" },
  ]) {
    await Effect.runPromise(
      Effect.flip(isolatedStart(incompatible, "codex", "approval-required", coordinator)),
    );
  }
  expect(selection.active(current.id)).toBe(false);
  expect(
    await Effect.runPromise(isolatedStart(current, "codex", "approval-required", coordinator)),
  ).toEqual({ threadId: current.id, endpoint });
  expect(selection.active(current.id)).toBe(true);
});

it("never sends an isolated turn without a live, qualified binding", async () => {
  const result = await Effect.runPromise(
    prepareWorkspaceTurn(undefined, current, undefined, 0, MessageId.make("request")).pipe(
      Effect.provideService(CodexDestinationRuntime, { threadId: current.id, endpoint }),
      Effect.flip,
    ),
  );
  expect(result.issue).toContain("No turn was sent");
});

it.each(["claudeAgent", "copilot", "pi"] as const)(
  "revalidates %s isolation after restart without converting an ordinary binding",
  async (provider) => {
    const { key, url, prefix, resumeCursor } = privateFixtures[provider];
    vi.stubEnv(`BIGBUD_ISOLATED_${prefix}_THREAD_ID`, current.id);
    vi.stubEnv(key, url);
    const binding: ProviderRuntimeBinding = {
      threadId: current.id,
      provider,
      runtimeMode: "approval-required",
      resumeCursor,
    };
    const start = (patch: Partial<ProviderRuntimeBinding> = {}) =>
      isolatedStart(current, provider, "approval-required", {
        selection: undefined,
        directory: { getBinding: () => Effect.succeed(Option.some({ ...binding, ...patch })) },
        prepare: () => Effect.die("not sending"),
      });
    expect(await Effect.runPromise(start())).toMatchObject({
      provider,
      endpoint: url,
      threadId: current.id,
    });
    for (const patch of [
      { provider: "codex" },
      { runtimeMode: "full-access" },
      { resumeCursor: null },
      { resumeCursor: { threadId: current.id } },
      { workspaceExecutionTargetId: "ssh:host=remote" },
      { providerRuntimeExecutionTargetId: "ssh:host=remote" },
    ] as const)
      await Effect.runPromise(Effect.flip(start(patch)));
    for (const invalid of [
      url.replace("4455", "80"),
      url.replace("4455", "65536"),
      url.replace("127.0.0.1", "localhost"),
      url + "?redirect=1",
      url.replace("127.0.0.1", "user@127.0.0.1"),
    ]) {
      vi.stubEnv(key, invalid);
      await Effect.runPromise(Effect.flip(start()));
    }
    vi.stubEnv(key, url);
    vi.stubEnv("BIGBUD_ISOLATED_CODEX_THREAD_ID", current.id);
    await Effect.runPromise(Effect.flip(start()));
  },
);

it.each(["claudeAgent", "copilot", "pi"] as const)(
  "keeps %s selected across interruption and restores only a matching durable provider",
  async (provider) => {
    const { key, url, model, resumeCursor } = privateFixtures[provider];
    const env = { [key]: url };
    const options = { platform: "darwin" as const, arch: "arm64", env };
    const empty = thread({
      session: null,
      queuedPrompts: [],
      modelSelection: model,
      runtimeMode: "approval-required",
    });
    const interrupted = {
      ...empty,
      session: {
        ...thread().session!,
        providerName: provider,
        runtimeMode: "approval-required" as const,
        status: "interrupted" as const,
        activeTurnId: null,
      },
    };
    const selection = makeWorkspaceIsolationSelection(options);
    expect(selection.select(empty.id, true, provider)).toBe(true);
    let binding: ProviderRuntimeBinding | undefined;
    const start = (
      state: ReturnType<typeof thread>,
      currentSelection = selection,
      requested: string = provider,
    ) =>
      isolatedStart(state, requested, "approval-required", {
        selection: currentSelection,
        directory: { getBinding: () => Effect.succeed(Option.fromNullishOr(binding)) },
        prepare: () => Effect.die("not a send"),
      });
    await Effect.runPromise(Effect.flip(start(empty, selection, "codex")));
    expect(selection.active(empty.id)).toBe(false);
    expect(await Effect.runPromise(start(empty))).toMatchObject({ provider, endpoint: url });
    expect(selection.active(empty.id)).toBe(true);
    expect(await Effect.runPromise(start(interrupted))).toMatchObject({ provider, endpoint: url });
    binding = {
      threadId: empty.id,
      provider,
      runtimeMode: "approval-required",
      resumeCursor,
    };
    const reloaded = makeWorkspaceIsolationSelection(options);
    await Effect.runPromise(Effect.flip(start(interrupted, reloaded, "codex")));
    await Effect.runPromise(
      Effect.flip(start(interrupted, makeWorkspaceIsolationSelection({ ...options, env: {} }))),
    );
    expect(await Effect.runPromise(start(interrupted, reloaded))).toMatchObject({
      provider,
      endpoint: url,
    });
    expect(reloaded.providerFor(empty.id)).toBe(provider);
    expect(reloaded.active(empty.id)).toBe(true);
    expect(reloaded.select(empty.id, false, provider)).toBe(false);
  },
);

it.each(["codex", "claudeAgent", "copilot", "pi"] as const)(
  "rollback refuses the %s host override but leaves unselected threads alone",
  async (provider) => {
    const fixture =
      provider === "codex"
        ? { prefix: "CODEX", key: "BIGBUD_ISOLATED_CODEX_RESPONSES_URL", url: endpoint }
        : privateFixtures[provider];
    const { prefix } = fixture;
    vi.stubEnv("BIGBUD_DISABLE_WORKSPACE_ACCESS", "1");
    vi.stubEnv(`BIGBUD_ISOLATED_${prefix}_THREAD_ID`, current.id);
    vi.stubEnv(fixture.key, fixture.url);
    const coordinator = {
      selection: undefined,
      directory: { getBinding: () => Effect.succeed(Option.none()) },
      prepare: () => Effect.die("not a send"),
    };
    await Effect.runPromise(
      Effect.flip(isolatedStart(current, provider, "approval-required", coordinator)),
    );
    vi.stubEnv(`BIGBUD_ISOLATED_${prefix}_THREAD_ID`, undefined);
    expect(
      await Effect.runPromise(isolatedStart(current, provider, "approval-required", coordinator)),
    ).toBeNull();
  },
);
