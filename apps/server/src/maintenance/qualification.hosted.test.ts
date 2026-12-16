import { expect, it } from "vitest";
import { hostedScenario, validateCaskInfo } from "./qualification.hosted.ts";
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
  for (const change of [
    { GITHUB_EVENT_NAME: "push" },
    { RUNNER_ENVIRONMENT: "self-hosted" },
    { RUNNER_OS: "Linux" },
    { INSTALLER: "yarn" },
    { INSTALLER: "cask" },
    { PROVIDER: "arbitrary" },
    { TO_VERSION: "latest" },
    { TO_VERSION: "1.9.9" },
    { TO_VERSION: "1.9.8" },
    { FROM_VERSION: "1.0.0-beta.1" },
    { TO_VERSION: "1.10.0 --force" },
  ])
    expect(() => hostedScenario({ ...env, ...change })).toThrow();
});

it("distinguishes cask source, version, status and integrity failures without leaking metadata", () => {
  const inputs = { ...env, INSTALLER: "cask", FROM_VERSION: "" };
  const info = {
    token: "codex",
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
