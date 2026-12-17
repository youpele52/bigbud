import { validateCaskDryRun, verifyLauncherHealth } from "./qualification.health.ts";
import { expect, it } from "vitest";
import {
  hostedScenario,
  validateCaskInfo,
  verifyCaskBaseRecord,
  verifyCaskContinuity,
} from "./qualification.hosted.ts";
import { providers } from "./qualification.fixtures.ts";
const env = {
  GITHUB_ACTIONS: "true",
  RUNNER_ENVIRONMENT: "github-hosted",
  RUNNER_OS: "macOS",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  PROVIDER: "codex",
  INSTALLER: "npm",
  FROM_VERSION: "1.9.9",
  TO_VERSION: "1.10.0",
};
it("limits package selection to a hosted manual run with increasing stable versions", () => {
  expect(hostedScenario(env).provider.package).toBe("@openai/codex");
  expect(
    hostedScenario({ ...env, INSTALLER: "cask", PROVIDER: "claude", FROM_VERSION: "" }).provider
      .token,
  ).toBe("claude-code");
  expect(hostedScenario({ ...env, INSTALLER: "cask" })).toMatchObject({
    from: "1.9.9",
    to: "1.10.0",
  });
  for (const change of [
    { GITHUB_EVENT_NAME: "push" },
    { RUNNER_ENVIRONMENT: "self-hosted" },
    { RUNNER_OS: "Linux" },
    { INSTALLER: "yarn" },
    { PROVIDER: "arbitrary" },
    { TO_VERSION: "latest" },
    { TO_VERSION: "1.9.9" },
    { TO_VERSION: "1.9.8" },
    { FROM_VERSION: "1.0.0-beta.1" },
    { TO_VERSION: "1.10.0 --force" },
  ])
    expect(() => hostedScenario({ ...env, ...change })).toThrow();
  expect(() => hostedScenario({ ...env, INSTALLER: "cask", FROM_VERSION: "latest" })).toThrow(
    /exact previously installed/,
  );
  expect(() =>
    hostedScenario({ ...env, INSTALLER: "cask", FROM_VERSION: "1.10.0", TO_VERSION: "1.9.9" }),
  ).toThrow(/newer than the cask base/);
});

it("distinguishes cask source, version, status and integrity failures without leaking metadata", () => {
  const inputs = { ...env, INSTALLER: "cask", FROM_VERSION: "" };
  const info = {
    token: "codex",
    url: "https://example.invalid/codex.zip",
    tap: "homebrew/cask",
    version: env.TO_VERSION,
    disabled: false,
    sha256: "a".repeat(64),
  };
  const check = (patch: Record<string, unknown>) =>
    validateCaskInfo(inputs, { casks: [{ ...info, ...patch }] });
  expect(() => check({})).not.toThrow();
  expect(() => check({ token: "other" })).toThrow(/token mismatch/);
  expect(() => check({ tap: "custom" })).toThrow(/source tap/);
  expect(() => check({ version: "1.10.1" })).toThrow(/received 1.10.1/);
  expect(() => check({ version: "private-value" })).toThrow(/received unrecognized/);
  expect(() => check({ disabled: true })).toThrow(/disabled/);
  expect(() => check({ sha256: "bad" })).toThrow(/SHA-256/);
});

it("accepts only an exact official previously installed base receipt", () => {
  const inputs = { ...env, INSTALLER: "cask", FROM_VERSION: "1.9.9" };
  const receipt = {
    mode: "guest-receipt",
    manager: "cask",
    version: "1.9.9",
    tool: "codex",
    package: "codex",
    source: "homebrew/cask",
    managerDigest: "a".repeat(64),
    evidenceDigest: "b".repeat(64),
    liveInstallerQualified: false,
  };
  expect(verifyCaskBaseRecord(inputs, receipt)).toEqual({
    version: "1.9.9",
    source: "homebrew/cask",
    managerDigest: receipt.managerDigest,
    evidenceDigest: receipt.evidenceDigest,
    verified: true,
  });
  for (const patch of [
    { version: "1.9.8" },
    { source: "custom/tap" },
    { manager: "npm" },
    { package: "other" },
    { managerDigest: "invalid" },
    { liveInstallerQualified: true },
  ])
    expect(() => verifyCaskBaseRecord(inputs, { ...receipt, ...patch })).toThrow(
      /official receipt/,
    );
});

it("binds dry-run evidence to the selected Homebrew action and cask", () => {
  expect(
    validateCaskDryRun(
      "upgrade",
      "==> Would upgrade 1 requested outdated package:\ncodex 1.9.9 -> 1.10.0",
      providers[0],
      "1.9.9",
      "1.10.0",
    ),
  ).toMatchObject({
    command: "brew upgrade --dry-run --cask",
    selectedToken: "codex",
  });
  expect(
    validateCaskDryRun("staged", "Would install 1 cask:\nclaude-code", providers[1]),
  ).toMatchObject({
    command: "brew install --dry-run --cask",
  });
  const color = String.fromCharCode(27);
  expect(
    validateCaskDryRun(
      "staged",
      `${color}[32m==>${color}[0m ${color}[1mWould install 1 cask:${color}[0m\ncodex`,
      providers[0],
    ).selectedToken,
  ).toBe("codex");
  for (const plan of [
    `Would install 1 cask:\nclaude-code${color}[2K`,
    `Would install 1 cask:\nclaude-code${color}[0m other`,
    "Would install 1 cask:\nclaude-code@latest",
    "Would install 1 cask:\nclaude-code\nWould install 1 dependency:\nother",
  ])
    expect(() => validateCaskDryRun("staged", plan, providers[1])).toThrow();
  expect(() => validateCaskDryRun("upgrade", "Would upgrade another-cask", providers[0])).toThrow(
    /did not identify/,
  );
});

it("checks launcher --version with an empty credential environment and no model call", async () => {
  let invocation: { path: string; args: string[]; env: NodeJS.ProcessEnv } | undefined;
  const health = await verifyLauncherHealth(
    providers[0],
    "/opt/homebrew/bin/codex",
    "1.10.0",
    async (path, args, options) => {
      invocation = { path, args, env: options.env };
      return { stdout: "codex-cli 1.10.0\n", stderr: "" };
    },
  );
  expect(invocation).toMatchObject({ path: "/opt/homebrew/bin/codex", args: ["--version"] });
  expect(Object.keys(invocation?.env ?? {}).toSorted()).toEqual([
    "HOME",
    "LC_ALL",
    "PATH",
    "TMPDIR",
  ]);
  expect(health).toMatchObject({
    command: "--version",
    version: "1.10.0",
    credentialEnvironment: "empty",
    modelCalls: false,
  });
  await expect(
    verifyLauncherHealth(providers[0], "/opt/homebrew/bin/codex", "1.10.0", async () => ({
      stdout: "codex-cli 11.10.0",
      stderr: "",
    })),
  ).rejects.toThrow(/did not match/);
});

it("rejects same-version cask drift and ignores only installation state", () => {
  const inputs = { ...env, INSTALLER: "cask", FROM_VERSION: "" };
  const info = {
    token: "codex",
    tap: "homebrew/cask",
    version: env.TO_VERSION,
    disabled: false,
    url: "https://example.invalid/tool?private=hidden",
    sha256: "a".repeat(64),
    artifacts: [{ binary: ["bin/codex"] }],
  };
  const check = (patch: Record<string, unknown>) =>
    verifyCaskContinuity(
      inputs,
      { casks: [info] },
      { casks: [{ ...info, installed: env.TO_VERSION, ...patch }] },
    );
  expect(JSON.stringify(check({}))).not.toContain("hidden");
  for (const patch of [
    { sha256: "b".repeat(64) },
    { url: "https://example.invalid/other" },
    { artifacts: [] },
    { ruby_source_checksum: { sha256: "c".repeat(64) } },
  ])
    expect(() => check(patch)).toThrow(/definition changed/);
});
