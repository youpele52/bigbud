import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CopilotRuntimeState } from "@bigbud/contracts/server/copilotRuntime";
import type { installCopilotRuntime } from "./Runtime.install.ts";
import { copilotRuntimeRequest } from "./Runtime.service.ts";
import { startCopilotJob } from "./Runtime.jobs.ts";
import { COPILOT_RUNTIME_VERSION } from "./Runtime.release.ts";
import {
  recordCopilotCompatibility,
  resetCopilotCompatibility,
  startCopilotRuntimeChecked,
} from "./Runtime.compatibility.ts";
import {
  acquireCopilotLease,
  readRuntimeState,
  writeRuntimeState,
} from "@bigbud/shared/copilotRuntime.storage";

const control = vi.hoisted(() => ({
  source: "missing" as CopilotRuntimeState["source"],
  available: false,
  version: "1.0.103",
  install: vi.fn<typeof installCopilotRuntime>(),
}));
vi.mock("./Runtime.install.ts", () => ({ installCopilotRuntime: control.install }));
vi.mock("./Runtime.discovery.ts", async (original) => ({
  ...(await original<typeof import("./Runtime.discovery.ts")>()),
  discoverCopilotRuntime: async () => ({
    available: control.available,
    source: control.source,
    path: control.available ? "/existing/copilot" : null,
    version: control.available ? control.version : null,
    installedSizeBytes: null,
    error: null,
  }),
}));
const ENABLED = { binaryPath: "copilot", enabled: true };
const roots: string[] = [];
const result = {
  path: "/fixture/copilot",
  directory: "/fixture",
  target: "darwin-arm64",
  version: "1.0.103",
};
beforeEach(() => {
  control.source = "missing";
  control.available = false;
  control.version = "1.0.103";
  control.install.mockReset();
  control.install.mockResolvedValue(result);
});
afterEach(async () => {
  resetCopilotCompatibility();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function storage() {
  const root = await mkdtemp(Path.join(tmpdir(), "copilot-service-"));
  roots.push(root);
  return root;
}
const status = (root: string) => copilotRuntimeRequest({ action: "status" }, ENABLED, root);
async function finished(root: string, phase: string) {
  await vi.waitFor(async () => expect((await status(root)).job?.phase).toBe(phase), {
    timeout: 5_000,
  });
}

describe("server-owned Copilot runtime lifecycle", () => {
  it("prompts only once for missing runtimes, never downloads during discovery or dismissal", async () => {
    const root = await storage();
    expect((await status(root)).onboarding).toBe(true);
    await copilotRuntimeRequest({ action: "acknowledge" }, ENABLED, root);
    expect((await status(root)).onboarding).toBe(false);
    expect(control.install).not.toHaveBeenCalled();
  });
  it.each(["configured", "managed", "bundled-native", "existing", "sdk"] as const)(
    "suppresses setup for existing %s and remembers it across later removal/upgrades",
    async (source) => {
      const root = await storage();
      control.source = source;
      control.available = true;
      expect((await status(root)).onboarding).toBe(false);
      // Discovery after a failed bridge copy must not authorize skipping preservation on update.
      expect(await readRuntimeState(root, ".bridge-preserved.json")).toBeUndefined();
      control.source = "missing";
      control.available = false;
      expect((await status(root)).onboarding).toBe(false);
      expect(control.install).not.toHaveBeenCalled();
    },
  );
  it("tracks one stable operation across status polls/reconnects and rejects a concurrent mutation", async () => {
    const root = await storage();
    let finish: (() => void) | undefined;
    control.install.mockImplementation(async ({ onProgress }) => {
      onProgress?.({ phase: "downloading", transferredBytes: 10, totalBytes: 100 });
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return result;
    });
    const initial = await copilotRuntimeRequest({ action: "install" }, ENABLED, root);
    const later = await status(root);
    expect(later.job?.id).toBe(initial.job?.id);
    const conflict = await copilotRuntimeRequest({ action: "update" }, ENABLED, root);
    expect(conflict.error).toContain("already in progress");
    expect(control.install).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () => expect((await status(root)).job?.transferredBytes).toBe(10));
    finish?.();
    await finished(root, "installed");
  });
  it("cancels only the matching active download and supports retry with a new identity", async () => {
    const root = await storage();
    control.install.mockImplementationOnce(
      async ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const initial = await copilotRuntimeRequest({ action: "install" }, ENABLED, root);
    const mismatch = await copilotRuntimeRequest(
      { action: "cancel", jobId: "../external" },
      ENABLED,
      root,
    );
    expect(mismatch.error).toContain("current Copilot download");
    await copilotRuntimeRequest({ action: "cancel", jobId: initial.job!.id }, ENABLED, root);
    await finished(root, "cancelled");
    const retry = await copilotRuntimeRequest({ action: "install" }, ENABLED, root);
    expect(retry.job?.id).not.toBe(initial.job?.id);
    await finished(root, "installed");
  });
  it("records failure and interrupted-owner recovery without automatic retry", async () => {
    const root = await storage();
    control.install.mockRejectedValueOnce(new Error("checksum mismatch"));
    await copilotRuntimeRequest({ action: "install" }, ENABLED, root);
    await finished(root, "error");
    expect((await status(root)).job?.error).toBe("checksum mismatch");
    await writeRuntimeState(root, ".job.json", {
      pid: 99999999,
      job: {
        operation: "install",
        id: "old",
        phase: "downloading",
        version: "1.0.103",
        transferredBytes: 12,
        totalBytes: 100,
        error: null,
      },
    });
    expect((await status(root)).job?.error).toContain("interrupted");
    expect(control.install).toHaveBeenCalledTimes(1);
  });
  it("checks repair admission before creating the runtime journal", async () => {
    const root = await storage();
    const authorize = vi.fn(async () => false);
    expect(
      await startCopilotJob(root, false, {
        authorize,
        writesStopped: () => false,
      }),
    ).toBe(false);
    expect(authorize).toHaveBeenCalledOnce();
    expect(await readRuntimeState(root, ".job.json")).toBeUndefined();
    expect(control.install).not.toHaveBeenCalled();

    expect(
      await startCopilotJob(root, false, {
        authorize: async () => true,
        writesStopped: () => true,
      }),
    ).toBe(false);
    expect(await readRuntimeState(root, ".job.json")).toBeUndefined();
  });
  it("checks an active runtime job under the admission lock", async () => {
    const root = await storage();
    let finish: (() => void) | undefined;
    control.install.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return result;
    });
    expect(
      await startCopilotJob(root, false, {
        authorize: async () => true,
        writesStopped: () => false,
      }),
    ).toBe(true);
    const authorize = vi.fn(async () => true);
    expect(
      await startCopilotJob(root, false, {
        authorize,
        writesStopped: () => false,
      }),
    ).toBe(false);
    expect(authorize).toHaveBeenCalledOnce();
    expect(control.install).toHaveBeenCalledOnce();
    finish?.();
    await finished(root, "installed");
  });
  it("defers managed admission while a Copilot client lease is active", async () => {
    const root = await storage();
    const release = await acquireCopilotLease(root);
    try {
      expect(
        await startCopilotJob(root, false, {
          authorize: async () => true,
          writesStopped: () => false,
        }),
      ).toBe(false);
      expect(await readRuntimeState(root, ".job.json")).toBeUndefined();
      expect(control.install).not.toHaveBeenCalled();
    } finally {
      await release();
    }
  });
  it("binds a fresh retry only to the current failed installation", async () => {
    const root = await storage();
    control.install.mockRejectedValueOnce(new Error("checksum mismatch"));
    await copilotRuntimeRequest({ action: "install" }, ENABLED, root);
    await finished(root, "error");
    const originalId = (await status(root)).job!.id;
    const bind = vi.fn(async (_id: string) => {});
    const admission = {
      authorize: async () => true,
      writesStopped: () => false,
      retry: { originalId, bind },
    };
    expect(
      await startCopilotJob(root, false, { ...admission, retry: { originalId: "stale", bind } }),
    ).toBe(false);
    expect(bind).not.toHaveBeenCalled();
    expect(await startCopilotJob(root, false, admission)).toBe(true);
    await finished(root, "installed");
    const retryId = (await status(root)).job!.id;
    expect(retryId).not.toBe(originalId);
    expect(bind).toHaveBeenCalledWith(retryId);
    expect(control.install).toHaveBeenCalledTimes(2);
  });
  it("intentional uninstall never re-enables onboarding", async () => {
    const root = await storage();
    await copilotRuntimeRequest({ action: "uninstall" }, ENABLED, root);
    await finished(root, "uninstalled");
    expect(await readRuntimeState(root, ".bridge-preserved.json")).toBe(true);
    expect((await status(root)).onboarding).toBe(false);
    expect(control.install).not.toHaveBeenCalled();
  });
});

describe("Copilot runtime compatibility state", () => {
  it("is unknown until a client has started the resolved runtime", async () => {
    const root = await storage();
    control.source = "existing";
    control.available = true;
    expect((await status(root)).compatibility).toBe("unknown");
    recordCopilotCompatibility("/existing/copilot", "incompatible");
    expect((await status(root)).compatibility).toBe("incompatible");
    expect(
      (await copilotRuntimeRequest({ action: "status" }, { ...ENABLED, enabled: false }, root))
        .compatibility,
    ).toBe("incompatible");
  });
  it("reports a managed copy of the previous pin as incompatible and updates to the new pin", async () => {
    const root = await storage();
    control.source = "managed";
    control.available = true;
    control.version = "1.0.105";
    // SDK v2 speaks protocol 4; the 1.0.105 runtime reports protocol 3.
    await startCopilotRuntimeChecked(async () => {
      throw new Error(
        "SDK protocol version mismatch: SDK supports versions 4-4, but server reports version 3.",
      );
    }, "/existing/copilot").catch(() => undefined);
    const before = await status(root);
    expect(before.compatibility).toBe("incompatible");
    expect(before.pinnedVersion).toBe(COPILOT_RUNTIME_VERSION);
    expect(before.version).not.toBe(before.pinnedVersion);
    expect(before.onboarding).toBe(false);
    // Reporting the state never downloads; only the explicit Update action does.
    expect(control.install).not.toHaveBeenCalled();
    await copilotRuntimeRequest({ action: "update" }, ENABLED, root);
    await finished(root, "installed");
    expect(control.install).toHaveBeenCalledTimes(1);
    expect(control.install.mock.calls[0]![0].release.version).toBe(COPILOT_RUNTIME_VERSION);
  });
  it("flags configured paths that come only from COPILOT_CLI_PATH", async () => {
    const root = await storage();
    control.source = "configured";
    control.available = true;
    vi.stubEnv("COPILOT_CLI_PATH", "/existing/copilot");
    expect((await status(root)).configuredFromEnvironment).toBe(true);
    const fromSettings = { binaryPath: "/existing/copilot", enabled: true };
    expect(
      (await copilotRuntimeRequest({ action: "status" }, fromSettings, root))
        .configuredFromEnvironment,
    ).toBe(false);
    control.source = "managed";
    expect((await status(root)).configuredFromEnvironment).toBe(false);
    vi.stubEnv("COPILOT_CLI_PATH", "");
    control.source = "configured";
    expect((await status(root)).configuredFromEnvironment).toBe(false);
  });
});
