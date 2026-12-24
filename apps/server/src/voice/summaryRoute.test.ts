import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider";
import { expect, it, vi } from "vitest";
import { createVoiceCleanupAdapter } from "./cleanupAdapter.ts";
import { routeVoiceSummary } from "./summaryRoute.ts";
import { ServerSettingsSnapshot } from "../ws/serverSettings.snapshot.ts";

const turn = { threadId: "thread", turnId: "original", sessionEpoch: 5 };
const text = "Final answer. ".repeat(30);
const author = { provider: "cliProxy", model: "original" } as const;
function fixture() {
  const owner = new AbortController();
  const resolve = vi.fn(async (): Promise<ModelSelection | null> => author);
  const generate = vi.fn(async () => "Chat summary.");
  const local = vi.fn(async (): Promise<string | null> => "Local summary.");
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    textGenerationModelSelection: { provider: "codex", model: "local" } as const,
  };
  const request = {
    settings,
    signal: owner.signal,
    text,
    turn,
    fallback: { resolve, generate },
    fingerprint: "pinned",
    local,
  };
  return { owner, resolve, generate, local, request };
}

it("does not inspect chat history or the author on local success", async () => {
  const { request, local, resolve, generate } = fixture();
  await expect(routeVoiceSummary(request)).resolves.toBe("Local summary.");
  expect(local).toHaveBeenCalledOnce();
  expect(resolve).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

it("sends just the completed reply to its verified author after a local failure", async () => {
  const { request, local, resolve, generate } = fixture();
  local.mockRejectedValueOnce(new Error("Offline"));
  await expect(routeVoiceSummary(request)).resolves.toBe("Chat summary.");
  expect(resolve).toHaveBeenCalledWith({ ...turn, text });
  expect(generate.mock.calls).toEqual([[author, text, request.signal, turn]]);
});

it("supports local Ollama chat as the fallback without a configured model", async () => {
  const { request, local, resolve, generate } = fixture();
  const origin = { provider: "codex", model: "other" } as const;
  resolve.mockResolvedValue(origin);
  await expect(
    routeVoiceSummary({
      ...request,
      fingerprint: null,
      settings: DEFAULT_SERVER_SETTINGS,
      fallback: { ...request.fallback, localFingerprint: () => "original-digest" },
    }),
  ).resolves.toBe("Local summary.");
  expect(local).toHaveBeenCalledWith(request.signal, "original-digest", origin);
  expect(generate).not.toHaveBeenCalled();
});

it.each(["local", "local:latest"])("does not retry the same model through %s", async (model) => {
  const { request, local, resolve, generate } = fixture();
  local.mockRejectedValueOnce(new Error("Offline"));
  resolve.mockResolvedValue({ provider: "codex", model });
  await expect(routeVoiceSummary(request)).rejects.toThrow();
  expect(local).toHaveBeenCalledOnce();
  expect(generate).not.toHaveBeenCalled();
});

it("never generates for a disabled preference or missing proof of origin", async () => {
  const { request, resolve, generate } = fixture();
  await expect(
    routeVoiceSummary({ ...request, fingerprint: null, turn: undefined }),
  ).rejects.toThrow();
  expect(resolve).not.toHaveBeenCalled();
  resolve.mockResolvedValue(null);
  await expect(routeVoiceSummary({ ...request, fingerprint: null })).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});

it("does not fall through after cancellation during local generation", async () => {
  const { request, owner, local, resolve } = fixture();
  local.mockImplementation(async () => {
    owner.abort();
    throw new Error("Stopped");
  });
  await expect(routeVoiceSummary(request)).rejects.toThrow();
  expect(resolve).not.toHaveBeenCalled();
});

it("fences an in-flight origin lookup on provider changes even if the settings are restored", async () => {
  const { request, resolve, generate } = fixture();
  const snapshots = new ServerSettingsSnapshot();
  snapshots.accept(DEFAULT_SERVER_SETTINGS);
  const adapter = createVoiceCleanupAdapter({
    settings: { currentSnapshot: snapshots.read, onSnapshotChange: snapshots.subscribe },
    fallback: request.fallback,
  });
  const { providers } = DEFAULT_SERVER_SETTINGS;
  resolve.mockImplementation(async () => {
    snapshots.accept({
      ...DEFAULT_SERVER_SETTINGS,
      providers: { ...providers, cliProxy: { ...providers.cliProxy, enabled: false } },
    });
    snapshots.accept(DEFAULT_SERVER_SETTINGS);
    return author;
  });
  await expect(adapter.requestSummary(text, request.signal, null, turn)).rejects.toThrow();
  expect(resolve).toHaveBeenCalledOnce();
  expect(generate).not.toHaveBeenCalled();
  adapter.close();
});

it("never redirects a Codex API reply to a newly configured Ollama model", async () => {
  const { request, local, resolve, generate } = fixture();
  resolve.mockResolvedValue({ provider: "codex", model: "api-model" });
  await expect(routeVoiceSummary({ ...request, fingerprint: null })).resolves.toBe("Chat summary.");
  expect(local).not.toHaveBeenCalled();
  expect(generate).toHaveBeenCalledOnce();
});

it("does not switch to a paid API if the original local digest disappears", async () => {
  const { request, local, resolve, generate } = fixture();
  resolve.mockResolvedValue({ provider: "codex", model: "other" });
  local.mockResolvedValue(null);
  await expect(
    routeVoiceSummary({
      ...request,
      fingerprint: null,
      fallback: { ...request.fallback, localFingerprint: () => "old" },
    }),
  ).rejects.toThrow();
  expect(local).toHaveBeenCalledOnce();
  expect(generate).not.toHaveBeenCalled();
});

it("releases a hung origin lookup on cancellation and ignores late proof", async () => {
  const { request, resolve, owner, generate } = fixture();
  const pending = Promise.withResolvers<ModelSelection>();
  resolve.mockReturnValueOnce(pending.promise);
  const result = routeVoiceSummary({ ...request, fingerprint: null });
  owner.abort();
  await expect(result).rejects.toThrow();
  pending.resolve(author);
  await pending.promise;
  expect(generate).not.toHaveBeenCalled();
});
