import * as FS from "node:fs";
import * as Path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopComputerUseRuntimeStatus } from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("@bigbud/shared/cua-driver/release", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@bigbud/shared/cua-driver/release")>();
  const Crypto = await import("node:crypto");
  const sha256 = Crypto.createHash("sha256").update("fake-archive").digest("hex");
  return {
    ...actual,
    CUA_DRIVER_VERSION: "0.76.3",
    selectCuaDriverRelease: (...args: Parameters<typeof actual.selectCuaDriverRelease>) => {
      const release = actual.selectCuaDriverRelease(...args);
      return { ...release, artifact: { ...release.artifact, sha256, appPath: null } };
    },
  };
});

import {
  installAndHandOffManagedRuntime,
  recoverManagedInstallAtStartup,
} from "./cuaDriver.install.handoff";
import { commitInstallTransaction } from "./cuaDriver.install.transaction";
import { resolveManagedPaths } from "./cuaDriver.paths";
import {
  fakeSteps,
  generationNames,
  makeBase,
  pointersAreValid,
  readPointers,
  removeBases,
  seedGeneration,
  setPointers,
} from "./cuaDriver.install.testSupport";

afterEach(removeBases);

type Health = "ready" | "degraded" | "restarting" | "broken";

/** Status for whatever `active.json` resolves to; the daemon runs that binary. */
function status(base: string, health: Health): DesktopComputerUseRuntimeStatus {
  return {
    available: true,
    ready: health === "ready",
    repairRequired: health === "broken",
    state: health === "broken" ? "incompatible" : health,
    daemonState: health === "broken" ? "stopped" : health,
    binaryPath: readPointers(base).active?.binaryPath ?? null,
    lastError: health === "ready" ? null : `daemon ${health}`,
    message: null,
  } as unknown as DesktopComputerUseRuntimeStatus;
}

function handOff(
  base: string,
  health: Health[],
  refresh = vi.fn(async () => undefined),
  precheck?: () => Promise<string | null>,
) {
  const getStatus = vi.fn(async () => status(base, health.shift() ?? "ready"));
  const result = installAndHandOffManagedRuntime({
    baseDir: base,
    hostBundleId: "host",
    getStatus,
    refresh,
    ...(precheck ? { precheck } : {}),
    inUsePaths: () => [String(readPointers(base).active?.binaryPath)],
    steps: fakeSteps(base, "0.76.3"),
  });
  return { result, refresh, getStatus };
}

function seedBaseline(base: string) {
  const baseline = seedGeneration(base, "0.38.0", "baseline");
  setPointers(base, baseline, null);
  return baseline;
}

describe("install hand-off", () => {
  it("confirms a healthy hand-off and releases the lock", async () => {
    const base = makeBase();
    const baseline = seedBaseline(base);
    const { result, refresh } = handOff(base, ["ready"]);

    await expect(result).resolves.toMatchObject({ ok: true, outcome: "applied" });
    expect(refresh).toHaveBeenCalledTimes(1);
    const pointers = readPointers(base);
    expect(pointers.active).toMatchObject({ runtimeVersion: "0.76.3" });
    expect(pointers.previous).toEqual(baseline);
    expect(pointers.transaction).toBe(false);
    expect(FS.existsSync(resolveManagedPaths(base).lockPath)).toBe(false);
  });

  it("keeps a switch whose daemon is degraded by permissions alone", async () => {
    const base = makeBase();
    seedBaseline(base);
    await expect(handOff(base, ["degraded"]).result).resolves.toMatchObject({ ok: true });
    expect(readPointers(base).active).toMatchObject({ runtimeVersion: "0.76.3" });
  });

  it.each<Health>(["broken", "restarting"])(
    "rolls back to the last verified pair when the new daemon is %s after the switch",
    async (health) => {
      const base = makeBase();
      const baseline = seedBaseline(base);
      const { result, refresh } = handOff(base, [health, "ready"]);

      const outcome = await result;
      expect(outcome).toMatchObject({ ok: false, outcome: "rolled-back" });
      expect(outcome.status.message).toContain(`daemon ${health}`);
      expect(outcome.status.message).toContain("previous runtime was restored.");
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(readPointers(base)).toEqual({ active: baseline, previous: null, transaction: false });
      expect(generationNames(base)).toEqual([expect.stringMatching(/-baseline$/)]);
    },
  );

  it("rolls back when the refresh itself fails", async () => {
    const base = makeBase();
    const baseline = seedBaseline(base);
    const refresh = vi
      .fn(async () => undefined)
      .mockRejectedValueOnce(new Error("backend failed to start"));
    const { result } = handOff(base, ["ready"], refresh);

    await expect(result).resolves.toMatchObject({
      ok: false,
      status: { message: expect.stringContaining("backend failed to start") },
    });
    expect(readPointers(base).active).toEqual(baseline);
    expect(pointersAreValid(base)).toBe(true);
  });

  it("changes nothing when the selection moved before the lock was taken", async () => {
    const base = makeBase();
    const baseline = seedBaseline(base);
    const { result, refresh } = handOff(base, ["ready"], undefined, async () => "changed");

    await expect(result).resolves.toMatchObject({
      ok: false,
      outcome: "unchanged",
      status: { message: "changed" },
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(readPointers(base)).toEqual({ active: baseline, previous: null, transaction: false });
    expect(FS.existsSync(resolveManagedPaths(base).lockPath)).toBe(false);
  });

  it("never lets a guarded request join another operation's install", async () => {
    const base = makeBase();
    seedBaseline(base);
    const first = handOff(base, ["ready"]);
    const second = handOff(base, ["ready"], undefined, async () => null);
    await expect(second.result).resolves.toMatchObject({ ok: false, outcome: "unchanged" });
    await expect(first.result).resolves.toMatchObject({ ok: true, outcome: "applied" });
    expect(second.refresh).not.toHaveBeenCalled();
  });

  it("coalesces concurrent requests in one process", async () => {
    const base = makeBase();
    seedBaseline(base);
    const first = handOff(base, ["ready"]);
    const second = handOff(base, ["ready"]);
    expect(second.result).toBe(first.result);
    await first.result;
    expect(first.refresh).toHaveBeenCalledTimes(1);
    expect(second.refresh).not.toHaveBeenCalled();
  });

  it("refuses a competing repair while another live process holds the lock", async () => {
    const base = makeBase();
    const baseline = seedBaseline(base);
    const { lockPath } = resolveManagedPaths(base);
    FS.mkdirSync(lockPath, { recursive: true });
    FS.writeFileSync(
      Path.join(lockPath, "owner.json"),
      JSON.stringify({ pid: process.ppid, token: "other", acquiredAt: Date.now() }),
    );
    const { result, refresh } = handOff(base, ["ready"]);

    await expect(result).resolves.toMatchObject({
      ok: false,
      status: { message: expect.stringContaining("in progress") },
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(readPointers(base).active).toEqual(baseline);
    expect(recoverManagedInstallAtStartup(base)).toBe("busy");
  });
});

describe("startup recovery", () => {
  it.each(["after-previous-pointer", "after-committed-record"] as const)(
    "restores the last verified pair of a switch interrupted %s",
    (crashStep) => {
      const base = makeBase();
      const baseline = seedBaseline(base);
      const next = seedGeneration(base, "0.76.3", "next");
      const other = seedGeneration(base, "0.9.1", "other");
      expect(() =>
        commitInstallTransaction({
          baseDir: base,
          stagedPath: String(next.versionPath),
          nextActive: next,
          nextPrevious: other,
          fault: (step) => {
            if (step === crashStep) throw new Error("crash");
          },
        }),
      ).toThrow("crash");

      expect(recoverManagedInstallAtStartup(base)).toBe("rolled-back");
      expect(readPointers(base)).toEqual({ active: baseline, previous: null, transaction: false });
      expect(recoverManagedInstallAtStartup(base)).toBe("none");
    },
  );
});
