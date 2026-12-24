import * as FS from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("@bigbud/shared/cua-driver/release", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@bigbud/shared/cua-driver/release")>();
  const Crypto = await import("node:crypto");
  const sha256 = Crypto.createHash("sha256").update("fake-archive").digest("hex");
  return {
    ...actual,
    // Offline: the real artifact, checked against the fake download's digest.
    selectCuaDriverRelease: (...args: Parameters<typeof actual.selectCuaDriverRelease>) => {
      const release = actual.selectCuaDriverRelease(...args);
      return { ...release, artifact: { ...release.artifact, sha256, appPath: null } };
    },
  };
});

import { stageAndCommitManagedRuntime } from "./cuaDriver.install";
import {
  cleanupUnreferencedVersions,
  commitInstallTransaction,
  confirmInstallTransaction,
  recoverInstallTransaction,
  type InstallTransactionStep,
} from "./cuaDriver.install.transaction";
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

function upgrade(base: string, steps = fakeSteps(base, "0.76.3")) {
  return stageAndCommitManagedRuntime({
    baseDir: base,
    hostBundleId: "host",
    version: "0.76.3",
    steps,
  });
}

describe("managed install forward upgrade", () => {
  it("activates the candidate last and keeps the verified baseline as rollback", async () => {
    const base = makeBase();
    const baseline = seedGeneration(base, "0.38.0", "baseline");
    setPointers(base, baseline, null);

    const result = await upgrade(base);

    expect(result.ok).toBe(true);
    const { active, previous, transaction } = readPointers(base);
    expect(active).toMatchObject({ runtimeVersion: "0.76.3", policyVersion: "2" });
    expect(previous).toEqual(baseline);
    expect(transaction).toBe(true);
    expect(pointersAreValid(base)).toBe(true);
    confirmInstallTransaction(base);
    expect(readPointers(base).transaction).toBe(false);
    expect(generationNames(base)).toHaveLength(2);
  });

  it("does not evict the other release's rollback on a same-version repair", async () => {
    const base = makeBase();
    const baseline = seedGeneration(base, "0.38.0", "baseline");
    const candidate = seedGeneration(base, "0.76.3", "candidate");
    setPointers(base, candidate, baseline);

    expect((await upgrade(base)).ok).toBe(true);
    expect(readPointers(base).previous).toEqual(baseline);
    confirmInstallTransaction(base);
    // The replaced candidate is unreferenced once confirmed; the baseline survives.
    expect(generationNames(base).some((name) => name.endsWith("-baseline"))).toBe(true);
    expect(generationNames(base).some((name) => name.endsWith("-candidate"))).toBe(false);
  });
});

function diskFull(step: InstallTransactionStep): void {
  if (step === "after-active-pointer") throw new Error("ENOSPC: no space left on device");
}

describe("managed install failures before the switch", () => {
  const failures: Array<[string, (base: string) => ReturnType<typeof fakeSteps>, string]> = [
    [
      "download failure",
      (base) => fakeSteps(base, "0.76.3", { download: () => Promise.reject(new Error("offline")) }),
      "offline",
    ],
    [
      "checksum mismatch",
      (base) =>
        fakeSteps(base, "0.76.3", {
          download: async (_url, path) => FS.writeFileSync(path, "tampered"),
        }),
      "checksum mismatch",
    ],
    [
      "unsafe archive member",
      (base) => fakeSteps(base, "0.76.3", { listMembers: async () => ["../escape"] }),
      "unsafe member",
    ],
    [
      "wrong executable",
      (base) =>
        fakeSteps(base, "0.76.3", {
          assertExecutable: () => {
            throw new Error("not a darwin binary");
          },
        }),
      "not a darwin binary",
    ],
    [
      "manifest or policy mismatch",
      (base) =>
        fakeSteps(base, "0.76.3", {
          verifyRuntime: () => Promise.reject(new Error("reports version 0.76.4")),
        }),
      "0.76.4",
    ],
    [
      "activation hang reaching its deadline",
      (base) =>
        fakeSteps(base, "0.76.3", {
          activate: () => Promise.reject(new Error("activation timed out")),
        }),
      "timed out",
    ],
  ];

  it.each(failures)("keeps the working runtime on %s", async (_label, steps, message) => {
    const base = makeBase();
    const baseline = seedGeneration(base, "0.38.0", "baseline");
    setPointers(base, baseline, null);

    const result = await upgrade(base, steps(base));

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining(message) });
    expect(readPointers(base)).toEqual({ active: baseline, previous: null, transaction: false });
    expect(generationNames(base)).toEqual([expect.stringMatching(/-baseline$/)]);
  });

  it("restores the prior pointers when the switch itself fails (disk full)", async () => {
    const base = makeBase();
    const baseline = seedGeneration(base, "0.38.0", "baseline");
    const older = seedGeneration(base, "0.9.1", "older");
    setPointers(base, older, baseline);

    const result = await upgrade(base, fakeSteps(base, "0.76.3", { fault: diskFull }));

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("ENOSPC") });
    expect(readPointers(base)).toEqual({ active: older, previous: baseline, transaction: false });
    expect(generationNames(base)).toHaveLength(2);
    expect(pointersAreValid(base)).toBe(true);
  });
});

describe("crash recovery at every pointer step", () => {
  const steps: InstallTransactionStep[] = [
    "after-prepared-record",
    "after-previous-pointer",
    "after-active-pointer",
    "after-committed-record",
  ];

  // No hand-off confirmed the switch, so every interrupted step restores the last verified pair.
  it.each(steps)("restores the prior pointers after a crash %s", (step) => {
    const base = makeBase();
    const baseline = seedGeneration(base, "0.38.0", "baseline");
    const older = seedGeneration(base, "0.9.1", "older");
    const next = seedGeneration(base, "0.76.3", "next");
    setPointers(base, older, null);
    const crash = (at: InstallTransactionStep) => {
      if (at === step) throw new Error("crash");
    };

    expect(() =>
      commitInstallTransaction({
        baseDir: base,
        stagedPath: String(next.versionPath),
        nextActive: next,
        nextPrevious: baseline,
        fault: crash,
      }),
    ).toThrow("crash");
    // Until recovery, cleanup keeps every generation the record names.
    cleanupUnreferencedVersions(base);
    expect(generationNames(base)).toHaveLength(3);

    expect(recoverInstallTransaction(base)).toBe("rolled-back");
    expect(readPointers(base)).toEqual({ active: older, previous: null, transaction: false });
    cleanupUnreferencedVersions(base);
    expect(generationNames(base)).toEqual([expect.stringMatching(/-older$/)]);
    expect(pointersAreValid(base)).toBe(true);
    expect(recoverInstallTransaction(base)).toBe("none");
  });

  it("discards a corrupt record without touching pointers", () => {
    const base = makeBase();
    const baseline = seedGeneration(base, "0.38.0", "baseline");
    setPointers(base, baseline, null);
    FS.writeFileSync(`${base}/runtime/cua-driver/install-transaction.json`, "{");
    expect(recoverInstallTransaction(base)).toBe("discarded");
    expect(readPointers(base)).toEqual({ active: baseline, previous: null, transaction: false });
  });

  it("keeps in-use generations through cleanup", () => {
    const base = makeBase();
    const running = seedGeneration(base, "0.38.0", "running");
    setPointers(base, null, null);
    cleanupUnreferencedVersions(base, [String(running.binaryPath)]);
    expect(generationNames(base)).toHaveLength(1);
    cleanupUnreferencedVersions(base);
    expect(generationNames(base)).toHaveLength(0);
  });
});
