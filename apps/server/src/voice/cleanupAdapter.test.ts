import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider";
import { expect, it, vi } from "vitest";

import { ServerSettingsSnapshot } from "../ws/serverSettings.snapshot.ts";
import { createVoiceCleanupAdapter, type VoiceTextGeneration } from "./cleanupAdapter.ts";
import { voiceFailureReason } from "./summary.ts";

const model: ModelSelection = { provider: "codex", model: "gpt-fixture" };
const threadModel: ModelSelection = { provider: "claudeAgent", model: "default" };
const turn = { threadId: "thread", turnId: "turn", sessionEpoch: 1 };
const reply = "The finished reply. ".repeat(20);

function fixture(effective: ModelSelection | null = model) {
  const snapshots = new ServerSettingsSnapshot();
  snapshots.accept(DEFAULT_SERVER_SETTINGS);
  const generation = {
    effectiveModel: vi.fn(async () => effective),
    threadModel: vi.fn(async (): Promise<ModelSelection | null> => threadModel),
    summarize: vi.fn(async (_input: Parameters<VoiceTextGeneration["summarize"]>[0]) => "A recap."),
    cleanup: vi.fn(
      async (_input: Parameters<VoiceTextGeneration["cleanup"]>[0]): Promise<number[]> => [2],
    ),
  } satisfies VoiceTextGeneration;
  const adapter = createVoiceCleanupAdapter({
    settings: { currentSnapshot: snapshots.read, onSnapshotChange: snapshots.subscribe },
    generation,
  });
  return { adapter, generation, snapshots };
}

it("summarizes only the reply text, with this thread's model as the last fallback", async () => {
  const { adapter, generation } = fixture();
  await expect(
    adapter.requestSummary(reply, new AbortController().signal, null, turn),
  ).resolves.toBe("A recap.");
  expect(generation.threadModel).toHaveBeenCalledWith("thread");
  const [input] = generation.summarize.mock.calls[0]!;
  expect(Object.keys(input).toSorted()).toEqual(["signal", "successful", "text"]);
  expect(input).toMatchObject({ text: reply, successful: threadModel });
});

it("reports a missing model only when no model exists anywhere", async () => {
  const { adapter, generation } = fixture(null);
  generation.threadModel.mockResolvedValue(null);
  const failure = await adapter
    .requestSummary(reply, new AbortController().signal, null, turn)
    .catch((error: unknown) => error);
  expect(voiceFailureReason(failure)).toBe("no-model");
  expect(generation.summarize).not.toHaveBeenCalled();
  // The thread's own model is enough when nothing is set or recent.
  generation.threadModel.mockResolvedValue(threadModel);
  await expect(
    adapter.requestSummary(reply, new AbortController().signal, null, turn),
  ).resolves.toBe("A recap.");
});

it("rejects formatted or failed summaries without a misleading reason", async () => {
  const { adapter, generation } = fixture();
  generation.summarize.mockResolvedValueOnce("**Markdown** recap");
  const formatted = await adapter
    .requestSummary(reply, new AbortController().signal, null, turn)
    .catch((error: unknown) => error);
  expect(voiceFailureReason(formatted)).toBeUndefined();
  generation.summarize.mockRejectedValueOnce(new Error("provider body"));
  const failed = await adapter
    .requestSummary(reply, new AbortController().signal, null, turn)
    .catch((error: unknown) => error);
  expect(voiceFailureReason(failed)).toBeUndefined();
});

it("names the effective model as the cleanup destination and validates its edits", async () => {
  const { adapter, generation } = fixture();
  const destination = await adapter.getDestination();
  expect(destination).toMatchObject({ label: "gpt-fixture" });
  expect(destination?.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  const request = {
    fingerprint: destination!.fingerprint,
    text: "go go home",
    candidates: [{ id: 2, start: 0, end: 3 }],
  };
  await expect(adapter.requestCleanup(request, new AbortController().signal)).resolves.toEqual([2]);
  expect(generation.cleanup.mock.calls[0]![0]).toMatchObject({
    text: "go go home",
    candidates: request.candidates,
  });
  generation.cleanup.mockResolvedValueOnce([7]);
  await expect(adapter.requestCleanup(request, new AbortController().signal)).rejects.toThrow();
  await expect(
    adapter.requestCleanup(
      { ...request, fingerprint: "f".repeat(64) },
      new AbortController().signal,
    ),
  ).rejects.toThrow(/consent/);
});

it("has no destination before any model exists", async () => {
  const { adapter } = fixture(null);
  await expect(adapter.getDestination()).resolves.toBeNull();
});

it("invalidates registered summaries when settings change", async () => {
  const { adapter, snapshots } = fixture();
  const before = adapter.summaryEpoch();
  snapshots.accept({ ...DEFAULT_SERVER_SETTINGS, textGenerationModelSelection: model });
  expect(adapter.summaryEpoch()).toBe(before + 1);
  adapter.close();
});

it("keeps Automatic cleanup consent when the automatic model changes, not when the setting does", async () => {
  const { adapter, generation, snapshots } = fixture();
  const automatic = await adapter.getDestination();
  generation.effectiveModel.mockResolvedValue(threadModel);
  const moved = await adapter.getDestination();
  expect(moved).toMatchObject({ label: "default", fingerprint: automatic!.fingerprint });
  snapshots.accept({ ...DEFAULT_SERVER_SETTINGS, textGenerationModelSelection: threadModel });
  expect((await adapter.getDestination())?.fingerprint).not.toBe(automatic!.fingerprint);
});
