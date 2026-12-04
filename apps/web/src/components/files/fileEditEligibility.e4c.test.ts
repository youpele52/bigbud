import { describe, expect, it } from "vitest";

import {
  canEditFilePreview,
  fileEditReadOnlyCopy,
  fileEditReadOnlyReason,
  fileSaveLimit,
} from "./fileEditEligibility";

const MiB = 1024 * 1024;
const hash = "a".repeat(64);

describe("E4c patch-save limits", () => {
  it("a patch-capable backend edits up to its cap, not the old 512 KiB", () => {
    const agent = { mode: "guarded", maxBytes: 1024 * MiB, patch: true } as const;
    const ssh = { mode: "guarded", maxBytes: 256 * MiB, patch: true } as const;
    expect(fileSaveLimit(agent)).toBe(1024 * MiB);
    const preview = { sha256: hash, truncated: false, executionTargetId: "ssh:host=a" };
    expect(canEditFilePreview({ ...preview, sizeBytes: 50 * MiB, edit: agent })).toBe(true);
    expect(canEditFilePreview({ ...preview, sizeBytes: 50 * MiB, edit: ssh })).toBe(true);
    expect(canEditFilePreview({ ...preview, sizeBytes: 256 * MiB + 1, edit: ssh })).toBe(false);
    expect(fileEditReadOnlyReason({ edit: ssh, sizeBytes: 256 * MiB + 1 })).toBe("tooLargeToSave");
    expect(fileEditReadOnlyCopy("tooLargeToSave", ssh)).toBe(
      "This file is larger than 256 MiB, the most that can be saved here, so it's read only.",
    );
  });

  it("an older backend keeps whole-file saves of at most 512 KiB", () => {
    const old = { mode: "guarded", maxBytes: 512 * 1024 } as const;
    expect(fileSaveLimit(old)).toBe(512 * 1024);
    expect(fileSaveLimit({ mode: "guarded", maxBytes: 1024 * MiB })).toBe(512 * 1024);
  });
});
