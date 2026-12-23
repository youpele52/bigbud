import type { Owner } from "./owner.ts";
import { expect, it, vi } from "vitest";
import { COPILOT_RUNTIME_VERSION as version } from "../provider/Layers/Copilot/Runtime.release.ts";
import { program } from "./inventory.ts";
import { activeVersionVerified } from "./health.ts";
import { localCopilotTarget } from "../provider/Layers/Copilot/Runtime.discovery.ts";
const fake = vi.hoisted(() => ({
  leases: 1,
  stdout: "",
  run: vi.fn(),
  preferred: [] as unknown[],
}));
vi.mock("@bigbud/shared/copilotRuntime.storage", () => ({
  activeCopilotLeases: async () => fake.leases,
  withCopilotRuntimeLock: async (_: string, f: () => Promise<boolean>) => f(),
}));
vi.mock("@bigbud/shared/copilotRuntime.paths", () => ({
  copilotRuntimeRoot: () => "/fixture",
  readManagedCopilotRuntime: (_root: string, preferredVersion?: string, hostTarget?: string) => {
    fake.preferred.push([preferredVersion, hostTarget]);
    return { version, path: "/fixture/copilot", directory: "/fixture" };
  },
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: (...args: unknown[]) => {
    fake.run();
    (args.at(-1) as (error: null, result: unknown) => void)(null, { stdout: fake.stdout });
  },
}));
it("requires an idle, matching, healthy managed runtime, not just an installed marker", async () => {
  const row = {
    program: program("copilot", "Copilot", {
      installer: "bigbud managed",
      installed: version,
      path: "/fixture/copilot",
    }),
    evidence: "proof",
  };
  expect(await activeVersionVerified({} as Owner, row, version)).toBe(false);
  expect(fake.run).not.toHaveBeenCalled();
  fake.leases = 0;
  fake.stdout = "1.0.0";
  expect(await activeVersionVerified({} as Owner, row, version)).toBe(false);
  fake.stdout = `GitHub Copilot CLI ${version}\n`;
  expect(await activeVersionVerified({} as Owner, row, version)).toBe(true);
  row.program.installer = "External";
  expect(await activeVersionVerified({} as Owner, row, version)).toBe(false);
  expect(fake.run).toHaveBeenCalledTimes(2);
  // The pinned record, not whatever `current` points at, is what this app verifies.
  expect(fake.preferred.length).toBeGreaterThan(0);
  expect(new Set(fake.preferred.map(String))).toEqual(
    new Set([String([version, localCopilotTarget()])]),
  );
});
