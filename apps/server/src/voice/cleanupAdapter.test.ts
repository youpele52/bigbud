import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import { ServerSettingsSnapshot } from "../ws/serverSettings.snapshot.ts";
import { createVoiceCleanupAdapter } from "./cleanupAdapter.ts";
import { resolve } from "node:path";

const input = {
  text: "Please check the logs, the logs before we release the update.",
  candidates: [{ id: 0, start: 21, end: 31 }],
};
beforeEach(() => {
  for (const key of ["OLLAMA_HOST", "CODEX_OSS_BASE_URL", "CODEX_OSS_PORT"])
    vi.stubEnv(key, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});
function fixture() {
  const snapshots = new ServerSettingsSnapshot();
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    textGenerationModelSelection: { provider: "codex" as const, model: "fixture" },
    providers: {
      ...DEFAULT_SERVER_SETTINGS.providers,
      codex: {
        ...DEFAULT_SERVER_SETTINGS.providers.codex,
        enabled: true,
        homePath: resolve("voice-test"),
      },
    },
  };
  snapshots.accept(settings);
  const runtime = {
    config: 'model_provider = "ollama"',
    digest: "a".repeat(64),
    remote: false,
    answer: '{"dropIds":[0]}',
  };
  const chat = vi.fn();
  const request = vi.fn(async (url: string, options: RequestInit) => {
    expect(options?.redirect).toBe("error");
    switch (String(url)) {
      case "http://127.0.0.1:11434/api/tags":
        return Response.json({ models: [{ name: "fixture:latest", digest: runtime.digest }] });
      case "http://127.0.0.1:11434/api/show":
        return Response.json({
          model_info: {},
          capabilities: ["completion"],
          ...(runtime.remote ? { remote_host: "cloud" } : {}),
        });
      case "http://127.0.0.1:11434/api/chat":
        chat(JSON.parse(String(options?.body)));
        return Response.json({
          model: "fixture:latest",
          done: true,
          message: { content: runtime.answer },
        });
      default:
        throw new Error("Unexpected request");
    }
  });
  const adapter = createVoiceCleanupAdapter({
    settings: { currentSnapshot: snapshots.read, onSnapshotChange: snapshots.subscribe },
    request,
    read: async () => runtime.config,
  });
  return { adapter, settings, runtime, snapshots, request, chat };
}
describe("stateless voice cleanup", () => {
  it("limits requests to the explicit selection, never an agent session", async () => {
    const { adapter, chat } = fixture();
    const dest = await adapter.getDestination();
    expect(dest?.label).toContain("fixture");
    await expect(
      adapter.requestCleanup(
        { ...input, fingerprint: dest!.fingerprint },
        new AbortController().signal,
      ),
    ).resolves.toEqual([0]);
    expect(chat).toHaveBeenCalledOnce();
    const body = chat.mock.calls[0]![0];
    expect(body).toMatchObject({ model: "fixture:latest", stream: false });
    expect(body.tools).toBeUndefined();
    expect(JSON.parse(body.messages[1].content)).toEqual(input);
    adapter.close();
  });
  it("does not send after model or selection changes, including A to B to A", async () => {
    const { adapter, settings, snapshots, runtime, chat } = fixture();
    const dest = await adapter.getDestination();
    snapshots.accept({ ...settings, textGenerationModelSelection: null });
    expect(await adapter.getDestination()).toBeNull();
    snapshots.accept(settings);
    expect((await adapter.getDestination())?.fingerprint).not.toBe(dest?.fingerprint);
    const current = await adapter.getDestination();
    runtime.digest = "b".repeat(64);
    await expect(
      adapter.requestCleanup(
        { ...input, fingerprint: current!.fingerprint },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    runtime.remote = true;
    expect(await adapter.getDestination()).toBeNull();
    expect(chat).not.toHaveBeenCalled();
    adapter.close();
  });
  it("invalidates a destination when settings change during config loading", async () => {
    const { settings, snapshots, runtime, request } = fixture();
    const adapter = createVoiceCleanupAdapter({
      settings: { currentSnapshot: snapshots.read },
      request,
      read: async () => {
        snapshots.accept({ ...settings, textGenerationModelSelection: null });
        return runtime.config;
      },
    });
    expect(await adapter.getDestination()).toBeNull();
    expect(request).not.toHaveBeenCalled();
    adapter.close();
  });
  it("invalidates a destination when the local config changes during Ollama checks", async () => {
    const { adapter, runtime, request } = fixture();
    request.mockImplementation(async (url) => {
      if (String(url).endsWith("/api/tags"))
        return Response.json({ models: [{ name: "fixture:latest", digest: runtime.digest }] });
      if (String(url).endsWith("/api/show")) {
        runtime.config = 'model_provider = "openai"';
        return Response.json({ model_info: {}, capabilities: ["completion"] });
      }
      throw new Error("Unexpected request");
    });
    expect(await adapter.getDestination()).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
    adapter.close();
  });
  it("rechecks local config immediately before dispatch", async () => {
    const { adapter: original, snapshots, runtime, request, chat } = fixture();
    original.close();
    let reads = 0;
    const adapter = createVoiceCleanupAdapter({
      settings: { currentSnapshot: snapshots.read, onSnapshotChange: snapshots.subscribe },
      request,
      read: async () => {
        reads++;
        if (reads === 5) runtime.config = 'model_provider = "openai"';
        return runtime.config;
      },
    });
    const destination = await adapter.getDestination();
    await expect(
      adapter.requestCleanup(
        { ...input, fingerprint: destination!.fingerprint },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(chat).not.toHaveBeenCalled();
    adapter.close();
  });
  it("rejects oversized or malformed cleanup input before local requests", async () => {
    const { adapter, request } = fixture();
    await expect(
      adapter.requestCleanup(
        { ...input, text: "x".repeat(8 * 1024 + 1), fingerprint: "a".repeat(64) },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    await expect(
      adapter.requestCleanup(
        {
          ...input,
          candidates: Array.from({ length: 33 }, (_, id) => ({ id, start: 0, end: 1 })),
          fingerprint: "a".repeat(64),
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    adapter.close();
  });
  it("rejects default, custom proxy and remote destinations before network access", async () => {
    const { adapter, runtime, request } = fixture();
    for (const config of [
      "",
      'model_provider="openai"',
      'model_provider="ollama"\n[model_providers.ollama]',
      'model_provider="ollama"\nprofile="other"',
    ]) {
      runtime.config = config;
      expect(await adapter.getDestination()).toBeNull();
    }
    expect(request).not.toHaveBeenCalled();
    adapter.close();
  });
  it("generates a bounded plain-text summary only through verified local Ollama", async () => {
    const { adapter, runtime, request, chat } = fixture();
    runtime.answer = "The change is ready, with one caveat.";
    await expect(adapter.requestSummary("Final reply", new AbortController().signal)).resolves.toBe(
      runtime.answer,
    );
    const body = chat.mock.calls[0]![0];
    expect(body).toMatchObject({ model: "fixture:latest", stream: false });
    expect(body.tools).toBeUndefined();
    expect(body.messages[1].content).toBe(JSON.stringify({ reply: "Final reply" }));
    expect(body.messages[0].content).toContain("1–3 short, friendly sentences");
    await expect(
      adapter.requestSummary("x".repeat(32 * 1024 + 1), new AbortController().signal),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(5);
    adapter.close();
  });

  it("rejects remote routing, stale identity and oversized summary output", async () => {
    const { adapter, snapshots, settings, runtime, request, chat } = fixture();
    runtime.answer = "x".repeat(601);
    await expect(adapter.requestSummary("reply", new AbortController().signal)).rejects.toThrow();
    expect(chat).toHaveBeenCalledOnce();
    runtime.answer = "answer";
    runtime.remote = true;
    await expect(adapter.requestSummary("reply", new AbortController().signal)).rejects.toThrow();
    expect(chat).toHaveBeenCalledOnce();
    runtime.remote = false;
    request.mockImplementation(async (url) => {
      if (String(url).endsWith("/api/tags"))
        return Response.json({ models: [{ name: "fixture:latest", digest: runtime.digest }] });
      if (String(url).endsWith("/api/show"))
        return Response.json({ model_info: {}, capabilities: ["completion"] });
      if (String(url).endsWith("/api/chat")) {
        snapshots.accept({ ...settings, textGenerationModelSelection: null });
        return Response.json({
          model: "fixture:latest",
          done: true,
          message: { content: "late result" },
        });
      }
      throw new Error("Unexpected request");
    });
    await expect(adapter.requestSummary("reply", new AbortController().signal)).rejects.toThrow();
    adapter.close();
  });

  it.each([
    '{"dropIds":[999]}',
    '{"dropIds":[0,0]}',
    '{"dropIds":[],"text":"replace"}',
    "no",
    "x".repeat(1025),
  ])("refuses invalid model output", async (content) => {
    const { adapter, runtime } = fixture();
    runtime.answer = content;
    const dest = await adapter.getDestination();
    await expect(
      adapter.requestCleanup(
        { ...input, fingerprint: dest!.fingerprint },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    adapter.close();
  });
});
