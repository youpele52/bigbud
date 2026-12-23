import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import {
  copilotCompatibility,
  IncompatibleCopilotRuntimeError,
  isCopilotProtocolMismatch,
  recordCopilotCompatibility,
  resetCopilotCompatibility,
  startCopilotRuntimeChecked,
} from "./Runtime.compatibility.ts";

const MISMATCH =
  "SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4.";
const roots: string[] = [];
afterEach(async () => {
  resetCopilotCompatibility();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function executable(contents = "binary") {
  const root = await mkdtemp(Path.join(tmpdir(), "copilot-compatibility-"));
  roots.push(root);
  const path = Path.join(root, "copilot");
  await writeFile(path, contents);
  return path;
}

describe("Copilot runtime compatibility", () => {
  it("detects the SDK protocol mismatch directly and through causes", () => {
    expect(isCopilotProtocolMismatch(new Error(MISMATCH))).toBe(true);
    expect(isCopilotProtocolMismatch(new Error("wrapped", { cause: new Error(MISMATCH) }))).toBe(
      true,
    );
    expect(isCopilotProtocolMismatch(MISMATCH)).toBe(true);
    expect(isCopilotProtocolMismatch(new Error("spawn ENOENT"))).toBe(false);
    expect(isCopilotProtocolMismatch(undefined)).toBe(false);
  });

  it("is unknown without a record and keys records by path", async () => {
    const path = await executable();
    expect(copilotCompatibility(null)).toBe("unknown");
    expect(copilotCompatibility(path)).toBe("unknown");
    recordCopilotCompatibility(path, "incompatible");
    expect(copilotCompatibility(path)).toBe("incompatible");
    recordCopilotCompatibility(path, "compatible");
    expect(copilotCompatibility(path)).toBe("compatible");
  });

  it("forgets a classification when the executable is replaced", async () => {
    const path = await executable();
    recordCopilotCompatibility(path, "incompatible");
    await writeFile(path, "a different, longer binary");
    expect(copilotCompatibility(path)).toBe("unknown");
  });

  it("forgets a classification when npm updates the package behind an unchanged loader", async () => {
    const loader = Path.join(Path.dirname(await executable()), "npm-loader.js");
    await writeFile(loader, "module.exports = require('./index.js');");
    const manifest = (version: string) =>
      writeFile(
        Path.join(Path.dirname(loader), "package.json"),
        JSON.stringify({ name: "@github/copilot", version }),
      );
    // Pin the loader's timestamp so only the package version can change the stamp.
    const fixed = new Date(1_700_000_000_000);
    await manifest("1.0.113");
    await utimes(loader, fixed, fixed);
    recordCopilotCompatibility(loader, "incompatible");
    expect(copilotCompatibility(loader)).toBe("incompatible");
    await manifest("1.0.112");
    await utimes(loader, fixed, fixed);
    expect((await stat(loader)).mtimeMs).toBe(fixed.getTime());
    expect(copilotCompatibility(loader)).toBe("unknown");
  });

  it("stays bounded at 32 records", () => {
    for (let index = 0; index < 33; index++)
      recordCopilotCompatibility(`/missing/${index}`, "compatible");
    expect(copilotCompatibility("/missing/0")).toBe("unknown");
    expect(copilotCompatibility("/missing/32")).toBe("compatible");
  });

  it("records a successful start as compatible", async () => {
    await startCopilotRuntimeChecked(async () => {}, "/runtime/ok");
    expect(copilotCompatibility("/runtime/ok")).toBe("compatible");
  });

  it("maps a mismatch to the shared message and keeps the raw error as cause", async () => {
    const raw = new Error(MISMATCH);
    const failure = await startCopilotRuntimeChecked(async () => {
      throw raw;
    }, "/runtime/new").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(INCOMPATIBLE_COPILOT_MESSAGE);
    expect((failure as Error).cause).toBe(raw);
    expect(failure).toBeInstanceOf(IncompatibleCopilotRuntimeError);
    expect(copilotCompatibility("/runtime/new")).toBe("incompatible");
  });

  it("rethrows other start errors unchanged without recording", async () => {
    const raw = new Error("spawn ENOENT");
    await expect(
      startCopilotRuntimeChecked(async () => {
        throw raw;
      }, "/runtime/missing"),
    ).rejects.toBe(raw);
    expect(copilotCompatibility("/runtime/missing")).toBe("unknown");
  });

  it("still maps a mismatch when the SDK chose its own runtime", async () => {
    await expect(
      startCopilotRuntimeChecked(async () => {
        throw new Error(MISMATCH);
      }, undefined),
    ).rejects.toThrow(INCOMPATIBLE_COPILOT_MESSAGE);
  });
});
