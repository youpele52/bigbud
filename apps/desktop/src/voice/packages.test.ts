import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceModel } from "@bigbud/contracts/voice";
import { downloadPackage } from "./download";
import { VoiceLibrary } from "./library";
import { isPackageModel, packagePartial, type PackageModel } from "./packageModel";
import { defaults, initialState, type VoiceSettings } from "./preferences";
import { VoicePackages } from "./packages";
import { updateStorage, voiceStorage } from "./storage";

const workerState = vi.hoisted(() => ({
  instances: [] as { terminated: boolean; event: (value: Record<string, unknown>) => void }[],
  onSend: undefined as
    | ((
        worker: { event: (value: Record<string, unknown>) => void },
        request: Record<string, unknown>,
      ) => void)
    | undefined,
}));
vi.mock("./apple", () => ({ appleSpeech: async () => null }));
vi.mock("./worker", () => ({
  VoiceWorker: class {
    terminated = false;
    constructor(
      readonly binary: string,
      readonly root: string,
      readonly event: (value: Record<string, unknown>) => void,
      readonly failed: (message: string) => void,
      readonly mode: string,
      readonly options: object,
    ) {
      workerState.instances.push(this);
    }
    async send(request: object) {
      workerState.onSend?.(this, request as Record<string, unknown>);
    }
    async terminate() {
      this.terminated = true;
    }
  },
}));

const digest = "a".repeat(64);
const componentDigest = "b".repeat(64);
const roles = ["encoder", "decoder", "joiner", "tokens"] as const;
function packageModel(): PackageModel {
  const files = roles.map((role) => ({
    role,
    filename: role === "tokens" ? "tokens.txt" : `${role}.onnx`,
    bytes: role === "encoder" ? 3 : 1,
    sha256: componentDigest,
  }));
  return {
    id: "voice-pack",
    name: "Voice pack",
    minFreeRam: 1,
    bytes: files.reduce((total, file) => total + file.bytes, 0),
    languages: ["en"],
    live: true,
    previewMode: "streaming",
    regional: false,
    installed: false,
    external: false,
    license: "MIT",
    repository: "example/voice-pack",
    sha256: digest,
    revision: "c".repeat(40),
    directory: "model-files",
    files,
  };
}
function settings() {
  return {
    roots: [],
    forgotten: [],
    discoveryRoots: () => [],
    save: vi.fn(),
  } as unknown as VoiceSettings;
}

let root = "";
const fetchMock = vi.fn<typeof fetch>();
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "voice-packages-job-"));
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

describe("voice package downloads and storage", () => {
  it("downloads all roles and resumes a digest-scoped partial", async () => {
    const model = packageModel();
    await writeFile(packagePartial(root, model, "encoder"), "en");
    fetchMock
      .mockResolvedValueOnce(
        new Response("c", {
          status: 206,
          headers: { "content-range": `bytes 2-2/3` },
        }),
      )
      .mockResolvedValueOnce(new Response("d"))
      .mockResolvedValueOnce(new Response("j"))
      .mockResolvedValueOnce(new Response("t"));
    const progress: string[] = [];

    await downloadPackage(root, model, [digest], new AbortController().signal, (_bytes, role) => {
      progress.push(role);
    });

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: expect.objectContaining({ range: "bytes=2-" }),
    });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(
      roles.map(
        (role) =>
          `https://huggingface.co/example/voice-pack/resolve/${model.revision}/model-files/${role === "tokens" ? "tokens.txt" : `${role}.onnx`}`,
      ),
    );
    expect(
      await Promise.all(roles.map((role) => readFile(packagePartial(root, model, role), "utf8"))),
    ).toEqual(["enc", "d", "j", "t"]);
    expect(progress).toContain("encoder");
    expect(progress).toContain("tokens");
  });

  it("rejects unauthorized and malformed package shapes before requesting files", async () => {
    const model = packageModel();
    await expect(
      downloadPackage(root, model, [], new AbortController().signal, () => {}),
    ).rejects.toThrow("Unapproved voice package");
    await expect(
      downloadPackage(
        root,
        { ...model, files: model.files.slice(1) },
        [digest],
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow("Unapproved voice package");
    expect(isPackageModel(model, [digest])).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("makes no network request until a package download is explicitly started", () => {
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("discards all package partials without removing installed model data", async () => {
    const model = packageModel();
    const state = initialState({ ...defaults });
    state.models = [{ ...model, runtimeRequired: true }];
    for (const role of roles) await writeFile(packagePartial(root, model, role), role);
    expect((await voiceStorage(root, settings(), state.models)).partials[model.id]).toBe(
      roles.join("").length,
    );

    await updateStorage(root, settings(), state, "discard", model.id);

    for (const role of roles)
      await expect(readFile(packagePartial(root, model, role))).rejects.toMatchObject({
        code: "ENOENT",
      });
  });
});

function runtime() {
  return {
    release: { version: "1", bytes: 10, models: [digest] },
    verifiedPath: vi.fn(async () => "/verified/runtime"),
  };
}

describe("VoicePackages lifecycle", () => {
  beforeEach(() => {
    workerState.instances = [];
    workerState.onSend = undefined;
  });

  it("does not start a worker or request the runtime on construction", () => {
    const state = initialState({ ...defaults });
    const pack = runtime();
    const packages = new VoicePackages(root, settings(), state, pack as never);
    expect(packages).toBeInstanceOf(VoicePackages);
    expect(pack.verifiedPath).not.toHaveBeenCalled();
    expect(workerState.instances).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects low memory before worker launch", async () => {
    const state = initialState({ ...defaults });
    const packages = new VoicePackages(root, settings(), state, runtime() as never);
    await expect(
      packages.verify(
        { ...packageModel(), minFreeRam: Number.MAX_SAFE_INTEGER },
        new AbortController().signal,
      ),
    ).rejects.toThrow("memory");
    expect(workerState.instances).toHaveLength(0);
  });

  it("rejects a stale package verification acknowledgement", async () => {
    const state = initialState({ ...defaults });
    const packages = new VoicePackages(root, settings(), state, runtime() as never);
    const model = packageModel();
    workerState.onSend = (worker, request) => {
      worker.event({
        type: "package-verified",
        job: "previous-job",
        model: request.model,
        digest: request.digest,
      });
    };

    await expect(packages.verify(model, new AbortController().signal)).rejects.toThrow(
      "Voice package verification failed.",
    );
    expect(workerState.instances[0]?.terminated).toBe(true);
    packages.close();
  });

  it("keeps a prepared worker active until stop, then terminates it on close", async () => {
    const state = initialState({ ...defaults });
    const packages = new VoicePackages(root, settings(), state, runtime() as never);
    const model: VoiceModel = { ...packageModel(), installed: true };
    workerState.onSend = (worker, request) => {
      worker.event({
        type: "catalog",
        language: "en",
        ranked: [model.id],
        models: [{ id: model.id, sha256: digest, installed: true }],
        request,
      });
    };

    const worker = await packages.prepare(
      model,
      new AbortController().signal,
      () => {},
      () => {},
    );
    expect(workerState.instances).toHaveLength(1);
    await packages.stop();
    expect(workerState.instances[0]?.terminated).toBe(true);
    expect(worker).toBe(workerState.instances[0]);
    packages.close();
  });
});

describe("VoiceLibrary package installation", () => {
  it("verifies a package using the installed runtime and cancels pending verification", async () => {
    const model = packageModel();
    fetchMock
      .mockResolvedValueOnce(new Response("enc"))
      .mockResolvedValueOnce(new Response("d"))
      .mockResolvedValueOnce(new Response("j"))
      .mockResolvedValueOnce(new Response("t"));
    const state = initialState({ ...defaults });
    state.runtime = { version: "1", bytes: 10, installed: true };
    state.storage = {
      freeBytes: 1_000_000_000,
      managedBytes: 0,
      partials: {},
      folders: [],
      forgotten: [],
    };
    const verifiedRuntime = runtime();
    const packages = new VoicePackages(root, settings(), state, verifiedRuntime as never);
    const requests: Record<string, unknown>[] = [];
    workerState.onSend = (_worker, request) => requests.push(request);
    const worker = { send: vi.fn(async () => {}), close: vi.fn() };
    const library = new VoiceLibrary(
      root,
      settings(),
      state,
      worker as never,
      vi.fn(),
      "unused",
      packages,
    );
    const detector = {
      id: "speech-detector",
      name: "Detector",
      bytes: 1,
      languages: ["en"],
      live: false,
      installed: true,
      external: false,
      license: "MIT",
      repository: "example/detector",
      revision: "d".repeat(40),
      filename: "detector.gguf",
      sha256: "e".repeat(64),
    };
    library.catalog([model, detector], [model.id], null, "en");
    const installation = library.install(model.id);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    library.cancel();
    await installation;

    expect(requests[0]).toMatchObject({ type: "verify-package", model: model.id });
    expect(verifiedRuntime.verifiedPath).toHaveBeenCalled();
    expect(state.download).toBeNull();
    library.close();
    packages.close();
  });
});
