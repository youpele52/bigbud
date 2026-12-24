import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import type { ProviderSession } from "@bigbud/contracts/orchestration/provider.ts";
import { expect, it, vi } from "vitest";
import { ServerSettingsSnapshot } from "../ws/serverSettings.snapshot.ts";
import { bindVoiceDispatch, captureVoiceDispatch, pinVoiceGateway } from "./summaryDispatch.ts";
import { cliProxySummaryIdentity } from "./summaryGenerate.routes.ts";
import { createVoiceCleanupAdapter } from "./cleanupAdapter.ts";

const turn = { threadId: ThreadId.make("one"), turnId: "accepted", sessionEpoch: 4 };
const model = { provider: "cliProxy", model: "fixture" } as const;
const session: ProviderSession = {
  ...turn,
  ...model,
  status: "ready",
  runtimeMode: "full-access",
  createdAt: "now",
  updatedAt: "now",
};
const text = "Reply. ".repeat(51);
const url = new URL("http://127.0.0.1:8000");
function fixture() {
  const snapshots = new ServerSettingsSnapshot();
  snapshots.accept(DEFAULT_SERVER_SETTINGS);
  const scope = { currentSnapshot: snapshots.read };
  const generate = vi.fn(async () => "Done.");
  const resolve = vi.fn(async () => model);
  const dispatch = bindVoiceDispatch(scope, resolve, generate);
  const adapter = createVoiceCleanupAdapter({ settings: scope, fallback: dispatch.fallback });
  const summarize = (epoch = 4) =>
    adapter.requestSummary(text, new AbortController().signal, null, {
      ...turn,
      sessionEpoch: epoch,
    });
  return { scope, generate, resolve, dispatch, summarize };
}

it("binds the gateway used by chat, not a later replacement or selected composer model", async () => {
  const { scope, generate, summarize, dispatch } = fixture();
  pinVoiceGateway(scope, turn.threadId, turn.sessionEpoch, url, "first");
  const accepted = captureVoiceDispatch(scope, session, model, 4);
  pinVoiceGateway(scope, turn.threadId, turn.sessionEpoch, url, "second");
  accepted?.(turn.turnId);
  await expect(summarize(5)).rejects.toThrow();
  await expect(summarize()).resolves.toBe("Done.");
  expect(generate).toHaveBeenCalledExactlyOnceWith(
    model,
    text,
    expect.any(AbortSignal),
    cliProxySummaryIdentity(url, "first"),
  );
  await expect(summarize()).rejects.toThrow();
  expect(generate).toHaveBeenCalledOnce();
  dispatch.close();
  await expect(summarize()).rejects.toThrow();
});

it("rejects remote provider execution, missing gateway identity, stale sessions and model drift", async () => {
  const { scope, generate, summarize, resolve } = fixture();
  expect(
    captureVoiceDispatch(
      scope,
      { ...session, providerRuntimeExecutionTargetId: "ssh:remote" },
      model,
      4,
    ),
  ).toBeUndefined();
  expect(captureVoiceDispatch(scope, session, model, 3)).toBeUndefined();
  await expect(summarize()).rejects.toThrow();
  expect(resolve).not.toHaveBeenCalled();
  captureVoiceDispatch(scope, session, model, 4)?.(turn.turnId);
  await expect(summarize()).rejects.toThrow();
  pinVoiceGateway(scope, turn.threadId, turn.sessionEpoch, url, "first");
  captureVoiceDispatch(scope, session, { ...model, model: "other" }, 4)?.(turn.turnId);
  await expect(summarize()).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});

it("does not require an Ollama config file to reach a verified Codex API route", async () => {
  const { scope } = fixture();
  const selection = { provider: "codex", model: "fixture" } as const;
  const generate = vi.fn(async () => "Done.");
  const adapter = createVoiceCleanupAdapter({
    settings: scope,
    read: async () => {
      throw Object.assign(new Error("No config"), { code: "ENOENT" });
    },
    fallback: { resolve: async () => selection, generate },
  });
  await expect(
    adapter.requestSummary(text, new AbortController().signal, null, turn),
  ).resolves.toBe("Done.");
  expect(generate).toHaveBeenCalledOnce();
});

it("binds generation to a single resolved selection even across concurrent lookups", async () => {
  const { scope, dispatch, generate } = fixture();
  pinVoiceGateway(scope, turn.threadId, turn.sessionEpoch, url, "first");
  captureVoiceDispatch(scope, session, model, 4)?.(turn.turnId);
  const fallback = dispatch.fallback;
  const results = await Promise.all([
    fallback.resolve({ ...turn, text }),
    fallback.resolve({ ...turn, text }),
  ]);
  const origins = results.filter((value) => value !== null);
  expect(origins).toHaveLength(1);
  const signal = new AbortController().signal;
  await expect(
    fallback.generate({ ...model, model: "other" }, text, signal, turn),
  ).rejects.toThrow();
  await expect(fallback.generate(origins[0]!, text, signal, turn)).resolves.toBe("Done.");
  await expect(fallback.generate(origins[0]!, text, signal, turn)).rejects.toThrow();
  expect(generate).toHaveBeenCalledOnce();
});

it("retains only the verified original local fingerprint and consumes it once", async ({
  onTestFinished,
}) => {
  vi.stubEnv("CODEX_PROFILE", "fixture");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const { scope, generate } = fixture();
  const selection = { provider: "codex", model: "fixture" } as const;
  const capture = vi.fn(async () => "original");
  const { fallback } = bindVoiceDispatch(scope, async () => selection, generate, capture);
  captureVoiceDispatch(scope, { ...session, ...selection }, selection, 4)?.(turn.turnId);
  const origin = await fallback.resolve({ ...turn, text });
  expect(origin).toEqual(selection);
  expect(fallback.localFingerprint?.(origin!)).toBe("original");
  await expect(
    fallback.generate(origin!, text, new AbortController().signal, turn),
  ).rejects.toThrow();
  expect(await fallback.resolve({ ...turn, text })).toBeNull();
  expect(generate).not.toHaveBeenCalled();
});

it("does not borrow a gateway from another session on the same thread", async () => {
  const { scope, summarize, generate } = fixture();
  pinVoiceGateway(scope, turn.threadId, 3, url, "previous");
  captureVoiceDispatch(scope, session, model, 4)?.(turn.turnId);
  await expect(summarize()).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});
