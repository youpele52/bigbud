import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { PI_LINUX_ELECTRON, linuxIsolationSupport } from "./WorkspaceNativeSandbox.linux.ts";
import {
  decodeLinuxSandboxVerdict,
  linuxSandboxState,
  recordLinuxSandboxState,
} from "./WorkspaceNativeSandbox.linux.probe.ts";
import { workspaceSandboxProbeExpectations } from "./WorkspaceNativeSandbox.ts";
import { workspaceIsolationSupport } from "./WorkspaceRouteSupport.ts";

const verdict = (value: unknown) => `noise\n${JSON.stringify(value)}\n`;

afterEach(() => recordLinuxSandboxState({ kind: "unconfigured" }));

describe("decodeLinuxSandboxVerdict", () => {
  it("accepts a qualified verdict with no reason", () => {
    expect(
      decodeLinuxSandboxVerdict(
        verdict({ version: 1, qualified: true, reason: null, landlockAbi: 6 }),
      ),
    ).toEqual({ kind: "probed", qualified: true, reason: null, landlockAbi: 6 });
  });

  it("keeps the launcher's refusal reason", () => {
    expect(
      decodeLinuxSandboxVerdict(
        verdict({ version: 1, qualified: false, reason: "userns-restricted", landlockAbi: 6 }),
      ),
    ).toMatchObject({ qualified: false, reason: "userns-restricted" });
  });

  it.each([
    ["empty output", ""],
    ["not JSON", "garbage"],
    ["another version", verdict({ version: 2, qualified: true, reason: null })],
    ["a qualified verdict with a reason", verdict({ version: 1, qualified: true, reason: "x" })],
    ["a non-boolean verdict", verdict({ version: 1, qualified: "yes" })],
    ["an unsafe reason", verdict({ version: 1, qualified: false, reason: "Bad Reason!" })],
  ])("treats %s as a failed probe", (_label, stdout) => {
    expect(decodeLinuxSandboxVerdict(stdout)).toMatchObject({
      qualified: false,
      reason: "probe-invalid",
    });
  });
});

describe("linuxIsolationSupport", () => {
  it("refuses until the launcher is installed and probed", () => {
    expect(linuxIsolationSupport({ kind: "unconfigured" })).toMatchObject({
      supported: false,
      reason: "platform-unsupported",
    });
    expect(linuxIsolationSupport({ kind: "pending" })).toMatchObject({
      supported: false,
      reason: "sandbox-probe-failed",
    });
  });

  it("refuses a failed probe as sandbox-probe-failed, naming the launcher's reason", () => {
    expect(
      linuxIsolationSupport({
        kind: "probed",
        qualified: false,
        reason: "userns-restricted",
        landlockAbi: 6,
      }),
    ).toMatchObject({
      supported: false,
      reason: "sandbox-probe-failed",
      detail: expect.stringContaining("userns-restricted"),
    });
  });

  it("offers every provider after a qualified probe; Pi only in the desktop's Electron", () => {
    recordLinuxSandboxState({ kind: "probed", qualified: true, reason: null, landlockAbi: 6 });
    for (const arch of ["x64", "arm64"])
      for (const provider of ["codex", "claudeAgent", "copilot"] as const)
        expect(workspaceIsolationSupport({ platform: "linux", arch, provider })).toEqual({
          supported: true,
        });
    const qualified = linuxSandboxState();
    expect(linuxIsolationSupport(qualified, "pi", "x64", PI_LINUX_ELECTRON)).toEqual({
      supported: true,
    });
    for (const electron of [undefined, "40.6.1", "39.0.0"])
      expect(linuxIsolationSupport(qualified, "pi", "arm64", electron)).toMatchObject({
        supported: false,
        reason: "provider-unqualified",
        detail: expect.stringContaining(`Electron ${PI_LINUX_ELECTRON} Node`),
      });
  });

  it("refuses an unnamed provider and an unsupported architecture", () => {
    const qualified = { kind: "probed", qualified: true, reason: null, landlockAbi: 6 } as const;
    expect(linuxIsolationSupport(qualified)).toMatchObject({ reason: "provider-unqualified" });
    expect(linuxIsolationSupport(qualified, "copilot", "ia32")).toMatchObject({
      supported: false,
      reason: "platform-unsupported",
    });
  });
});

it("keeps the probe expectations identical to the launcher's", () => {
  const source = readFileSync(
    new URL("../../../../crates/bigbud-linux-sandbox/src/probe/report.rs", import.meta.url),
    "utf8",
  );
  const rust = [...source.matchAll(/\("([a-z-]+)", Outcome::(Allowed|Denied)\)/gu)].map(
    ([, check, outcome]) => ({ check, expect: outcome!.toLowerCase() }),
  );
  expect(rust).toEqual([...workspaceSandboxProbeExpectations]);
});
