import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { windowsSandboxProbeExpectations } from "./WorkspaceNativeSandbox.ts";
import { recordWindowsSandboxState } from "./WorkspaceNativeSandbox.windows.probe.ts";
import { workspaceIsolationSupport } from "./WorkspaceRouteSupport.ts";

const providers = ["codex", "claudeAgent", "copilot", "pi"] as const;
const support = (provider: (typeof providers)[number]) =>
  workspaceIsolationSupport({ platform: "win32", arch: "x64", provider });

afterEach(() => recordWindowsSandboxState({ kind: "unconfigured" }));

describe("Windows provider route", () => {
  it("refuses until the AppContainer launcher is installed and probed", () => {
    expect(support("codex")).toMatchObject({ supported: false, reason: "platform-unsupported" });
    recordWindowsSandboxState({ kind: "pending" });
    expect(support("codex")).toMatchObject({ supported: false, reason: "sandbox-probe-failed" });
  });

  it("names the launcher's reason when the probe fails", () => {
    recordWindowsSandboxState({
      kind: "probed",
      qualified: false,
      reason: "appcontainer-unavailable",
      landlockAbi: null,
    });
    expect(support("claudeAgent")).toMatchObject({
      supported: false,
      reason: "sandbox-probe-failed",
      detail: expect.stringContaining("appcontainer-unavailable"),
    });
  });

  it("still refuses every provider after a qualified probe until Windows binaries are pinned", () => {
    recordWindowsSandboxState({ kind: "probed", qualified: true, reason: null, landlockAbi: null });
    for (const provider of providers)
      expect(support(provider)).toMatchObject({ supported: false, reason: "provider-unqualified" });
  });
});

it("keeps the probe expectations identical to the Windows launcher's", () => {
  const source = readFileSync(
    new URL("../../../../crates/bigbud-windows-sandbox/src/probe/report.rs", import.meta.url),
    "utf8",
  );
  const rust = [...source.matchAll(/\("([a-z-]+)", Outcome::(Allowed|Denied)\)/gu)].map(
    ([, check, outcome]) => ({ check, expect: outcome?.toLowerCase() }),
  );
  expect(rust).toEqual([...windowsSandboxProbeExpectations]);
  expect(rust).toHaveLength(9);
});
