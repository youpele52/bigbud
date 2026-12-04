/**
 * Regression for 4e45c7cfa7 ("Fixed remote saves on Linux hosts without acl and attr"): a
 * Direct SSH patch save refused `hostToolUnavailable` showed "Save failed", then "The file
 * still matches the original version. Review and retry to save your draft." and a Retry save
 * that could never work. These pin the pure rules behind the fix: which refusals offer Retry,
 * when the whole-file fallback may run, and the copy that names the workspace.
 */
import type { ProjectFileTextFormat } from "@bigbud/contracts/workspace/project";
import { ProjectWriteFileRefusal } from "@bigbud/contracts/workspace/projectWritePatch.ts";
import { describe, expect, it } from "vitest";

import { presentFilesErrorMessage } from "./FilesPanel.errors";
import {
  fallbackWroteNothing,
  isPermanentRefusal,
  refusalMessage,
  wholeSaveFallbackAllowed,
} from "./fileEditDrafts.refusals";
import type { DraftEntry } from "./fileEditDrafts.state";

const DIRECT = "ssh:host=box&transport=direct-ssh";
const utf8: ProjectFileTextFormat = { encoding: "utf-8", bom: false, lineEnding: "lf" };
const refused = (refusal: string, writeDisposition = "terminal") =>
  Object.assign(new Error("refused"), { refusal, writeDisposition });
const entry = (overrides: Record<string, unknown> = {}) =>
  ({ executionTargetId: DIRECT, format: utf8, ...overrides }) as unknown as DraftEntry;

describe("regression 4e45c7cfa7: refusal classification", () => {
  // Every wire refusal is classified on purpose: a new one must be added here deliberately.
  const RETRY: Record<ProjectWriteFileRefusal, boolean> = {
    hostToolUnavailable: false,
    extendedAttributes: false,
    hardLinked: false,
    foreignOwner: false,
    notRegular: false,
    fileNotWritable: false,
    folderNotWritable: false,
    tooLarge: false,
    insufficientSpace: true,
    busy: true,
    serverBusy: true,
    tooManySaves: true,
  };

  it("classifies every refusal the contract can send", () => {
    expect(Object.keys(RETRY).toSorted()).toEqual([...ProjectWriteFileRefusal.literals].toSorted());
    for (const [refusal, retry] of Object.entries(RETRY))
      expect(isPermanentRefusal(refusal), refusal).toBe(!retry);
    expect(isPermanentRefusal(undefined)).toBe(false);
    expect(isPermanentRefusal("somethingNew")).toBe(false);
  });

  it("tells a Direct SSH user what to install and to use Check disk, naming the workspace", () => {
    const raw = refusalMessage("The host is missing a tool.", "hostToolUnavailable", true);
    expect(raw).toContain("Install python3 (or the acl and attr packages)");
    expect(raw).toContain("Check disk");
    expect(raw).toContain("Nothing was written");
    expect(raw).not.toContain("still matches the original version");
    const shown = presentFilesErrorMessage(raw, DIRECT);
    expect(shown).toContain("on box");
    expect(shown).not.toMatch(/this SSH host/i);
  });

  it("keeps a permanent refusal's own detail and a transient refusal's plain copy", () => {
    expect(refusalMessage("Hard linked.", "hardLinked", true)).toBe(
      "Hard linked. Nothing was written; your draft is retained. Fix this on the host, then use Check disk to retry.",
    );
    expect(refusalMessage("Busy.", "busy", true)).toBe(
      "Busy. Nothing was written; your draft is retained.",
    );
    // The agent transport has no install hint: its tools ship with it.
    expect(refusalMessage("Missing tool.", "hostToolUnavailable", false)).toContain(
      "Fix this on the host",
    );
  });
});

describe("regression 4e45c7cfa7: whole-file fallback eligibility", () => {
  it("allows exactly one shape: Direct SSH, hostToolUnavailable, terminal, small UTF-8", () => {
    expect(wholeSaveFallbackAllowed(entry(), refused("hostToolUnavailable"), "two\n")).toBe(true);
    expect(
      wholeSaveFallbackAllowed(entry({ format: undefined }), refused("hostToolUnavailable"), "x"),
    ).toBe(true);
    expect(
      wholeSaveFallbackAllowed(
        entry({ format: { ...utf8, encoding: "UTF-8" } }),
        refused("hostToolUnavailable"),
        "x",
      ),
    ).toBe(true);
  });

  it.each([
    ["another refusal", entry(), refused("extendedAttributes"), "x"],
    ["a transient refusal", entry(), refused("busy"), "x"],
    ["an outcome that may have written", entry(), refused("hostToolUnavailable", "unknown"), "x"],
    ["a plain error", entry(), new Error("boom"), "x"],
    [
      "the remote agent",
      entry({ executionTargetId: "ssh:host=box&transport=agent" }),
      refused("hostToolUnavailable"),
      "x",
    ],
    ["a local file", entry({ executionTargetId: undefined }), refused("hostToolUnavailable"), "x"],
    [
      "a non-UTF-8 file",
      entry({ format: { ...utf8, encoding: "shift_jis" } }),
      refused("hostToolUnavailable"),
      "x",
    ],
    [
      "a UTF-8 file with a BOM",
      entry({ format: { ...utf8, bom: true } }),
      refused("hostToolUnavailable"),
      "x",
    ],
    ["a NUL byte", entry(), refused("hostToolUnavailable"), "a\0b"],
    ["a lone surrogate", entry(), refused("hostToolUnavailable"), "a\uD800b"],
    ["more than 512 KiB", entry(), refused("hostToolUnavailable"), "é".repeat(256 * 1024 + 1)],
  ])("never falls back for %s", (_, draftEntry, cause, written) => {
    expect(wholeSaveFallbackAllowed(draftEntry, cause, written)).toBe(false);
  });

  it("uses the format the user chose to save in over the file's own", () => {
    const chosen = entry({ format: { ...utf8, encoding: "shift_jis" }, writeFormat: utf8 });
    expect(wholeSaveFallbackAllowed(chosen, refused("hostToolUnavailable"), "x")).toBe(true);
  });

  it("shows the original refusal only when the fallback provably wrote nothing", () => {
    expect(fallbackWroteNothing({ writeDisposition: "terminal" })).toBe(true);
    expect(fallbackWroteNothing({ writeDisposition: "not-dispatched" })).toBe(true);
    expect(fallbackWroteNothing({ writeDisposition: "unknown" })).toBe(false);
    expect(fallbackWroteNothing({ writeDisposition: "terminal", conflict: true })).toBe(false);
    expect(fallbackWroteNothing(new Error("no disposition"))).toBe(false);
    expect(fallbackWroteNothing(null)).toBe(false);
  });
});
