import { describe, expect, it } from "vitest";

import { selectRollbackPointer, type RuntimePointer } from "./cuaDriver.install.pointers";
import type { ResolvedComputerUseRuntime } from "./cuaDriver.runtime";

const KNOWN = new Set(["0.9.1", "0.38.0", "0.76.3"]);

/** `version` null models a pointer with no recorded release; `broken` fails validation. */
function pointer(name: string, version: string | null, broken = false): RuntimePointer {
  return { versionPath: `/v/${name}`, runtimeVersion: version, broken };
}

async function usable(value: RuntimePointer): Promise<ResolvedComputerUseRuntime | null> {
  if (value.broken === true) return null;
  const version = typeof value.runtimeVersion === "string" ? value.runtimeVersion : null;
  return {
    source: "managed",
    binaryPath: `${String(value.versionPath)}/bin/cua-driver`,
    policyPath: `${String(value.versionPath)}/policy/bigbud.yaml`,
    version,
    verifiedVersion: version !== null && KNOWN.has(version) ? (version as "0.38.0") : null,
  };
}

function select(
  active: RuntimePointer | null,
  previous: RuntimePointer | null,
  installingVersion = "0.76.3",
) {
  return selectRollbackPointer({ active, previous, installingVersion, usable });
}

const rejectValidation = () => Promise.reject(new Error("manifest failed"));

describe("rollback source selection", () => {
  it("keeps nothing on a fresh install", async () => {
    await expect(select(null, null)).resolves.toEqual({ pointer: null, write: false });
  });

  it("retains an old-only active generation", async () => {
    const old = pointer("old", "0.38.0");
    await expect(select(old, null)).resolves.toEqual({ pointer: old, write: true });
  });

  it("prefers a verified 0.38.0 over 0.9.1 in either slot order", async () => {
    const baseline = pointer("baseline", "0.38.0");
    const older = pointer("older", "0.9.1");
    await expect(select(baseline, older)).resolves.toEqual({ pointer: baseline, write: true });
    await expect(select(older, baseline)).resolves.toEqual({ pointer: baseline, write: false });
  });

  it("retains 0.9.1 as such when it is the only working rollback", async () => {
    const older = pointer("older", "0.9.1");
    await expect(select(pointer("broken", "0.38.0", true), older)).resolves.toEqual({
      pointer: older,
      write: false,
    });
    await expect(select(older, pointer("missing", "0.38.0", true))).resolves.toEqual({
      pointer: older,
      write: true,
    });
  });

  it("never assumes a backup exists when nothing validates", async () => {
    await expect(
      select(pointer("a", "0.38.0", true), pointer("b", "0.9.1", true)),
    ).resolves.toEqual({ pointer: null, write: false });
  });

  it("keeps the other release's slot on a same-version repair", async () => {
    const candidate = pointer("candidate", "0.76.3");
    const baseline = pointer("baseline", "0.38.0");
    await expect(select(candidate, baseline)).resolves.toEqual({ pointer: baseline, write: false });
  });

  it("keeps the last good same-version generation when no other release works", async () => {
    const pinA = pointer("pin-a", "0.38.0");
    await expect(select(pinA, pointer("pin-b", "0.38.0"), "0.38.0")).resolves.toEqual({
      pointer: pinA,
      write: true,
    });
    await expect(select(pinA, null, "0.38.0")).resolves.toEqual({ pointer: pinA, write: true });
  });

  it("ranks an unrecorded release below the last good same-version generation", async () => {
    const pinA = pointer("pin-a", "0.38.0");
    const unknown = pointer("unknown", null);
    await expect(select(pinA, unknown, "0.38.0")).resolves.toEqual({ pointer: pinA, write: true });
    // With nothing better, an unrecorded release that validates on policy v1 is kept.
    await expect(select(null, unknown)).resolves.toEqual({ pointer: unknown, write: false });
  });

  it("treats a rejected validation as unusable", async () => {
    await expect(
      selectRollbackPointer({
        active: pointer("a", "0.38.0"),
        previous: null,
        installingVersion: "0.76.3",
        usable: rejectValidation,
      }),
    ).resolves.toEqual({ pointer: null, write: false });
  });
});
