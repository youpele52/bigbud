import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { type Duration, Effect } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearCursorHostCache,
  cursorHostCacheKey,
  cursorHostLoginCommand,
  detectCursorHostFromVersion,
  rememberCursorHost,
  resolveCursorHost,
} from "./Provider.host.ts";

const tempDirs: string[] = [];

/** A fake CLI that counts its `--version` runs in `<dir>/runs`. */
function writeVersionBinary(output: string, delaySeconds = 0): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bigbud-cursor-host-"));
  tempDirs.push(dir);
  const binaryPath = path.join(dir, "agent");
  fs.writeFileSync(
    binaryPath,
    `#!/bin/sh\necho run >> '${dir}/runs'\n${delaySeconds ? `sleep ${delaySeconds}\n` : ""}echo '${output}'\n`,
    { mode: 0o755 },
  );
  return binaryPath;
}

function runCount(binaryPath: string): number {
  const runs = path.join(path.dirname(binaryPath), "runs");
  return fs.existsSync(runs) ? fs.readFileSync(runs, "utf8").trim().split("\n").length : 0;
}

const runResolve = (binaryPath: string, timeout?: Duration.Input) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return yield* resolveCursorHost(binaryPath, spawner, timeout);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

afterEach(() => {
  clearCursorHostCache();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("detectCursorHostFromVersion", () => {
  it.each([
    ["grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]", "grok-unified"],
    ["2.0.25", "grok-unified"],
    ["2026.11.22-e9042b2", "legacy-cursor"],
    ["2025.01.01", "legacy-cursor"],
    ["2026.11.22-e9042b2\nextra line", "legacy-cursor"],
    ["grok 3.1.0 (abc) [unified]", "grok-unified"],
    ["grok 1.0.96", "grok-unified"],
  ] as const)("reads %j as %s", (text, host) => {
    expect(detectCursorHostFromVersion(text)).toBe(host);
  });

  it.each([null, undefined, "", "Cursor Agent", "unexpected argument"])(
    "leaves %j unidentified",
    (text) => {
      expect(detectCursorHostFromVersion(text)).toBeUndefined();
    },
  );
});

describe("cursorHostLoginCommand", () => {
  it("names each host's sign-in command", () => {
    expect(cursorHostLoginCommand("grok-unified")).toBe("grok login");
    expect(cursorHostLoginCommand("legacy-cursor")).toBe("agent login");
  });
});

describe("cursorHostCacheKey", () => {
  it("changes when the resolved binary changes", () => {
    const first = writeVersionBinary("2026.11.22-e9042b2");
    const second = writeVersionBinary("grok 2.0.25");
    const keyA = cursorHostCacheKey("agent", () => first);
    const keyB = cursorHostCacheKey("agent", () => second);
    expect(keyA).toBeDefined();
    expect(keyB).toBeDefined();
    expect(keyA).not.toBe(keyB);
  });

  it("is undefined when the command cannot be resolved", () => {
    expect(cursorHostCacheKey("agent", () => null)).toBeUndefined();
  });
});

describe("resolveCursorHost", () => {
  it("detects Grok Build from --version", async () => {
    const binary = writeVersionBinary("grok 2.0.25 (d45bc0d81417) [unified]");
    expect(await runResolve(binary)).toBe("grok-unified");
  });

  it("detects the legacy Cursor CLI from --version", async () => {
    const binary = writeVersionBinary("2026.11.22-e9042b2");
    expect(await runResolve(binary)).toBe("legacy-cursor");
  });

  it("keeps the legacy launch for unknown output or a missing binary", async () => {
    expect(await runResolve(writeVersionBinary("something else"))).toBe("legacy-cursor");
    expect(await runResolve(path.join(os.tmpdir(), "bigbud-no-such-agent"))).toBe("legacy-cursor");
  });

  it("probes each binary once, including an unrecognised answer", async () => {
    const grok = writeVersionBinary("grok 2.0.25 [unified]");
    await runResolve(grok);
    expect(await runResolve(grok)).toBe("grok-unified");
    expect(runCount(grok)).toBe(1);

    const unknown = writeVersionBinary("something else");
    await runResolve(unknown);
    expect(await runResolve(unknown)).toBe("legacy-cursor");
    expect(runCount(unknown)).toBe(1);
  });

  it("uses a host seeded by the status probe without spawning", async () => {
    const binary = writeVersionBinary("2026.11.22-e9042b2");
    await Effect.runPromise(rememberCursorHost(binary, "grok-unified"));
    expect(await runResolve(binary)).toBe("grok-unified");
    expect(runCount(binary)).toBe(0);
  });

  it("falls back to the legacy launch when --version does not answer in time", async () => {
    const slow = writeVersionBinary("grok 2.0.25", 5);
    expect(await runResolve(slow, "200 millis")).toBe("legacy-cursor");
  });

  it("falls back to the legacy launch when spawning itself crashes", async () => {
    const binary = writeVersionBinary("grok 2.0.25");
    const broken = {
      spawn: () => {
        throw new Error("no spawner in this test");
      },
    } as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"];
    expect(await Effect.runPromise(resolveCursorHost(binary, broken))).toBe("legacy-cursor");
  });
});
