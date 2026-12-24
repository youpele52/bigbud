import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startCodexAppServerProcessAsync } from "./codexAppServerManager.process.ts";
import {
  assertSupportedCodexCliVersion,
  assertSupportedCodexCliVersionAsync,
  CODEX_VERSION_CHECK_TIMEOUT_MS,
} from "./codexVersionCheck.ts";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "bigbud-codex-version-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const fakeCodex = (body: string) => {
  const binaryPath = join(cwd, "codex");
  writeFileSync(binaryPath, `#!/bin/sh\n${body}\n`);
  chmodSync(binaryPath, 0o755);
  return { binaryPath, cwd };
};

const outcome = async (check: () => unknown) => {
  try {
    return { value: await check() };
  } catch (error) {
    return { message: (error as Error).message };
  }
};

describe.skipIf(process.platform === "win32")("Codex version check", () => {
  it.each([
    ["a supported version", "echo 'codex-cli 99.1.0'"],
    ["an old version", "echo 'codex-cli 0.1.0'"],
    ["a failing command", "echo broken >&2; exit 3"],
    ["unreadable output", "echo nothing"],
  ])("gives the same result as the blocking check for %s", async (_name, body) => {
    const input = fakeCodex(body);
    expect(await outcome(() => assertSupportedCodexCliVersionAsync(input))).toEqual(
      await outcome(() => assertSupportedCodexCliVersion(input)),
    );
  });

  it("reports a missing binary the same way", async () => {
    const input = { binaryPath: join(cwd, "absent"), cwd };
    const result = await outcome(() => assertSupportedCodexCliVersionAsync(input));
    expect(result).toEqual(await outcome(() => assertSupportedCodexCliVersion(input)));
    expect(result.message).toContain("is not installed or not executable");
  });

  it("reports a corrupt binary the same way", async () => {
    const input = fakeCodex("");
    writeFileSync(input.binaryPath, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 1, 2, 3]));
    const result = await outcome(() => assertSupportedCodexCliVersionAsync(input));
    if (process.platform === "linux") {
      // glibc's execvp hands a file the kernel cannot run to /bin/sh, which then fails.
      expect(result.message).toContain("Codex CLI version check failed.");
      return;
    }
    expect(result.message).toContain("Failed to execute Codex CLI version check");
    expect(result.message).toContain("ENOEXEC");
  });

  it("leaves the event loop free while Codex answers", async () => {
    const input = fakeCodex("sleep 0.4; echo 'codex-cli 99.1.0'");
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 10);
    expect(await assertSupportedCodexCliVersionAsync(input)).toBe("99.1.0");
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(5);
  });

  it("gives up at the time limit even when a descendant keeps the output open", async () => {
    const startedAt = Date.now();
    const result = await outcome(() =>
      assertSupportedCodexCliVersionAsync(fakeCodex("sleep 8 & wait")),
    );
    expect(result.message).toContain("Failed to execute Codex CLI version check");
    expect(Date.now() - startedAt).toBeLessThan(CODEX_VERSION_CHECK_TIMEOUT_MS + 2_000);
  }, 10_000);

  it("does not start the app server when the start is aborted during the check", async () => {
    const started = join(cwd, "started");
    const finished = join(cwd, "check-finished");
    // The check ignores a polite stop request, and must still be gone after the abort.
    const { binaryPath } = fakeCodex(
      `trap '' TERM; if [ "$1" = "--version" ]; then sleep 0.3; touch '${finished}'; echo 'codex-cli 99.1.0'; else touch '${started}'; fi`,
    );
    const abort = new AbortController();
    const start = startCodexAppServerProcessAsync({ binaryPath } as never, cwd, abort.signal);
    setTimeout(() => abort.abort(new Error("cancelled")), 100);
    await expect(start).rejects.toThrow("cancelled");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(existsSync(started)).toBe(false);
    expect(existsSync(finished)).toBe(false);
  });
});
