import { it, expect, vi } from "vitest";
import { VoiceLibrary } from "./library";
import { defaults, initialState, type VoiceSettings } from "./preferences";
import type { VoiceWorker } from "./worker";
import { voiceStorage } from "./storage";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  mkdir: vi.fn(async () => undefined),
  statfs: vi.fn(async () => ({ bavail: 1_000_000_000, bsize: 1 })),
}));
vi.mock("./apple", () => ({ appleSpeech: async () => null }));
vi.mock("./download", async (original) => ({
  ...(await original<typeof import("./download")>()),
  download: vi.fn(async () => undefined),
}));
vi.mock("./storage", async (original) => ({
  ...(await original<typeof import("./storage")>()),
  voiceStorage: vi.fn(async () => ({ freeBytes: 1_000_000_000, partials: {} })),
}));

function fixture() {
  const state = initialState({ ...defaults });
  const settings = { discoveryRoots: () => [], forgotten: [] } as unknown as VoiceSettings;
  const library = new VoiceLibrary("unused", settings, state, {} as VoiceWorker, vi.fn(), "unused");
  const models = ["batch", "live", "foreign", "speech-detector"].map((id) => ({
    id,
    name: id,
    bytes: 100,
    repository: "example/model",
    filename: "test.gguf",
    revision: "a".repeat(40),
    sha256: "b".repeat(64),
    languages: ["en"],
    live: id === "live",
    external: false,
    installed: id === "speech-detector",
    license: "MIT",
  }));
  state.storage = {
    freeBytes: 1_000_000_000,
    managedBytes: 0,
    partials: {},
    folders: [],
    forgotten: [],
  };
  return { state, models, library };
}

it("preloads only the chosen verified local model while enabled and idle", () => {
  const { state, models, library } = fixture();
  const worker = { preload: vi.fn(), unload: vi.fn() };
  Object.assign(library, { worker });
  Object.assign(state.preferences, { enabled: true, model: "live", dictationEnabled: true });
  models[1]!.installed = true;
  library.catalog(models, ["batch", "live"], null, "en");
  expect(worker.preload).not.toHaveBeenCalled();
  state.preferences.preloadModel = true;
  library.catalog(models, ["batch", "live"], null, "en");
  expect(worker.preload).toHaveBeenCalledExactlyOnceWith("live", 100);
  worker.preload.mockClear();
  library.suspend(true);
  expect(worker.unload).toHaveBeenCalledOnce();
  library.preload();
  library.suspend(false);
  const ready = state.preferences;
  for (const patch of [
    { paused: true },
    { enabled: false },
    { dictationEnabled: false },
    { model: "apple-speech" },
    { model: "batch" },
  ]) {
    state.preferences = { ...ready, ...patch };
    library.preload();
  }
  state.preferences = ready;
  state.status = "listening";
  library.preload();
  state.status = "idle";
  library.catalog(models, ["batch"], null, "en");
  library.catalog(
    models.filter((m) => m.id !== "speech-detector"),
    ["live"],
    null,
    "en",
  );
  expect(worker.preload).not.toHaveBeenCalled();
  library.close();
});

it("distinguishes provisional matches from benchmarks without changing selection", () => {
  const { state, models, library } = fixture();
  library.catalog(models, ["batch", "live"], null, "en");
  expect(state.recommended).toBe("batch");
  expect(state.models.find((m) => m.id === "foreign")?.compatible).toBe(false);
  state.preferences.preferLive = true;
  library.recommend();
  expect(state.recommended).toBe("live");
  expect(state.measuredRecommendation).toBeNull();
  expect(state.preferences.model).toBeNull();
  library.close();
});

it("preserves a compatible explicit choice even when a live result qualifies", () => {
  const { state, models, library } = fixture();
  state.preferences.preferLive = true;
  models[0]!.installed = true;
  library.catalog(models, ["batch", "live"], null, "en");
  expect(state.recommended).toBe("batch");
  library.catalog(models, ["batch", "live"], "live", "en");
  expect(state.recommended).toBe("live");
  state.preferences.model = "batch";
  library.recommend();
  expect(state.recommended).toBe("batch");
  expect(state.preferences.model).toBe("batch");
  library.close();
});

it("blocks capture throughout a cancellable download preflight", async () => {
  const { state, models, library } = fixture();
  const send = vi.fn(async () => undefined);
  Object.assign(library, { worker: { send, close: vi.fn() } });
  library.catalog(models, ["batch", "live"], null, "en");

  let finishStorage!: () => void;
  const preflight = new Promise<Awaited<ReturnType<typeof voiceStorage>>>((resolve) => {
    finishStorage = () =>
      resolve({
        freeBytes: 1_000_000_000,
        managedBytes: 0,
        folders: [],
        forgotten: [],
        partials: {},
      });
  });
  vi.mocked(voiceStorage).mockImplementationOnce(() => preflight);
  const installation = library.install("batch");

  expect(state.download).toMatchObject({ model: "batch", stage: "downloading" });
  library.cancel();
  expect(state.download).not.toBeNull();
  finishStorage();
  await installation;

  expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "verify" }));
  expect(state.download).toBeNull();
  library.close();
});

it("coalesces repeated scans while discovery is pending", async () => {
  const { library } = fixture();
  const send = vi.fn(async () => undefined);
  Object.assign(library, { worker: { send } });

  await library.scan();
  await library.scan();

  expect(send).toHaveBeenCalledTimes(1);
  library.close();
});

it("refreshes installed state and ignores verification events after cancellation", async () => {
  const { state, models } = fixture();
  let library: VoiceLibrary;
  const worker = {
    send: vi.fn(async (message: { type: string }) => {
      if (message.type === "scan") {
        for (const model of models)
          model.installed = model.id === "batch" || model.id === "speech-detector";
        library.catalog(models, ["batch", "live"], null, "en");
      }
    }),
    close: vi.fn(),
  };
  library = new VoiceLibrary(
    "unused",
    { discoveryRoots: () => [], forgotten: [] } as unknown as VoiceSettings,
    state,
    worker as unknown as VoiceWorker,
    vi.fn(),
    "unused",
  );
  library.catalog(models, ["batch", "live"], null, "en");

  const install = library.install("batch");
  await vi.waitFor(() =>
    expect(worker.send).toHaveBeenCalledWith(expect.objectContaining({ type: "verify" })),
  );
  library.cancel();
  await install;
  library.verified("batch");

  expect(worker.close).toHaveBeenCalledOnce();
  expect(state.models.find((model) => model.id === "batch")?.installed).toBe(true);
  expect(state.download).toBeNull();
  library.close();
});

it("expires verification, closes its worker, and preserves the timeout error", async () => {
  vi.useFakeTimers();
  const { state, models } = fixture();
  let notifyVerify!: () => void;
  const verifyStarted = new Promise<void>((resolve) => {
    notifyVerify = resolve;
  });
  const worker = {
    send: vi.fn(async (message: { type: string }) => {
      if (message.type === "verify") notifyVerify();
    }),
    close: vi.fn(),
  };
  const library = new VoiceLibrary(
    "unused",
    { discoveryRoots: () => [], forgotten: [] } as unknown as VoiceSettings,
    state,
    worker as unknown as VoiceWorker,
    vi.fn(),
    "unused",
  );
  library.catalog(models, ["batch", "live"], null, "en");

  const installation = library.install("batch");
  const timedOut = expect(installation).rejects.toThrow("Voice download timed out.");
  await verifyStarted;
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  await timedOut;
  library.verified("batch");

  expect(worker.close).toHaveBeenCalledOnce();
  expect(worker.send).toHaveBeenCalledOnce();
  expect(state.error).toBe("Voice download timed out.");
  expect(state.scanning).toBe(false);
  library.close();
  vi.useRealTimers();
});

it("does not publish or accept verification after close", async () => {
  const { state, models } = fixture();
  const publish = vi.fn();
  const worker = { send: vi.fn(async () => undefined), close: vi.fn() };
  const library = new VoiceLibrary(
    "unused",
    { discoveryRoots: () => [], forgotten: [] } as unknown as VoiceSettings,
    state,
    worker as unknown as VoiceWorker,
    publish,
    "unused",
  );
  library.catalog(models, ["batch", "live"], null, "en");
  const installation = library.install("batch");
  await vi.waitFor(() =>
    expect(worker.send).toHaveBeenCalledWith(expect.objectContaining({ type: "verify" })),
  );

  library.close();
  const publications = publish.mock.calls.length;
  await installation;
  library.verified("batch");

  expect(worker.close).toHaveBeenCalledOnce();
  expect(publish).toHaveBeenCalledTimes(publications);
});
