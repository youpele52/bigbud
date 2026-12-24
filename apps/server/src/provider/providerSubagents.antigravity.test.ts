import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { PROVIDER_SUBAGENT_CAPABILITIES } from "./providerSubagents.capabilities.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const VALIDATION_DOC = "docs/validation/antigravity-acp-qualification-2026-12-21.md";

describe("Antigravity providerSubagent gate", () => {
  it("keeps subagents gated with no mapped fields and no Stop", () => {
    const capability = PROVIDER_SUBAGENT_CAPABILITIES.antigravity;
    expect(capability.support).toBe("gated");
    expect(capability.fields).toEqual([]);
    expect(capability.stop).toBeUndefined();
  });

  it("cites the Phase 0 qualification evidence that exists in the repository", () => {
    const capability = PROVIDER_SUBAGENT_CAPABILITIES.antigravity;
    expect(capability.evidence).toContain(VALIDATION_DOC);
    expect(existsSync(path.join(repoRoot, VALIDATION_DOC))).toBe(true);
    // The ACP mapping exists; the gate stays until a live capture confirms agy's data.
    expect(capability.evidence).toContain("live capture");
    expect(capability.tests).toContain("provider/Layers/Antigravity/Adapter.subagents.test.ts");
  });
});
