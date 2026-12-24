import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { copilotRuntimeRoot, readManagedCopilotRuntime } from "@bigbud/shared/copilotRuntime.paths";
import { resolveCopilotRuntimeInvocation } from "./Adapter.types.cli.ts";
import { COPILOT_RUNTIME_VERSION } from "./Runtime.release.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function versionDirectory(root: string, relative: string, marked = true) {
  const directory = Path.join(root, relative);
  await mkdir(Path.join(directory, "package"), { recursive: true });
  const binary = Path.join(directory, "package", "copilot");
  await writeFile(binary, "binary", { mode: 0o755 });
  if (marked)
    await writeFile(Path.join(directory, ".bigbud-owned"), `bigbud.copilot.v1\n${relative}\n`);
  return { directory, binary };
}

async function ownedRuntime(target = "darwin-arm64") {
  const root = await mkdtemp(Path.join(tmpdir(), "bigbud-copilot-paths-"));
  roots.push(root);
  const relative = `1.0.103/${target}`;
  const { directory, binary } = await versionDirectory(root, relative);
  await writeFile(Path.join(root, "current"), `${relative}\n`);
  return { root, directory, binary };
}

describe("Copilot runtime storage", () => {
  it("uses application-data paths, not the signed bundle or auth directories", () => {
    expect(copilotRuntimeRoot({ platform: "darwin", home: "/home/me", env: {} })).toBe(
      "/home/me/Library/Application Support/bigbud/runtimes/copilot",
    );
    expect(copilotRuntimeRoot({ platform: "linux", home: "/home/me", env: {} })).toBe(
      "/home/me/.local/share/bigbud/runtimes/copilot",
    );
    expect(
      copilotRuntimeRoot({ platform: "linux", home: "/home/me", env: { XDG_DATA_HOME: "/data" } }),
    ).toBe("/data/bigbud/runtimes/copilot");
    expect(
      copilotRuntimeRoot({
        platform: "linux",
        home: "/home/me",
        env: { XDG_DATA_HOME: "relative" },
      }),
    ).toContain("/home/me/.local/share/");
    expect(
      copilotRuntimeRoot({
        platform: "win32",
        home: "C:\\Users\\me",
        env: { APPDATA: "D:\\Data" },
      }),
    ).toBe("D:\\Data\\bigbud\\runtimes\\copilot");
  });

  it("resolves only owned, published, executable runtime files", async () => {
    const { root, directory, binary } = await ownedRuntime();
    expect(readManagedCopilotRuntime(root)).toEqual({
      path: binary,
      version: "1.0.103",
      target: "darwin-arm64",
      directory,
    });
    await chmod(binary, 0o644);
    if (process.platform !== "win32") expect(readManagedCopilotRuntime(root)).toBeUndefined();
    await chmod(binary, 0o755);
    await rm(Path.join(directory, ".bigbud-owned"));
    expect(readManagedCopilotRuntime(root)).toBeUndefined();
  });

  it.each(["../external", "1.0.103/../../external", "/external", "1.0.103/darwin-arm64\nextra"])(
    "rejects pointer %s",
    async (pointer) => {
      const { root } = await ownedRuntime();
      await writeFile(Path.join(root, "current"), pointer);
      expect(readManagedCopilotRuntime(root)).toBeUndefined();
    },
  );

  it("refuses symlinks at the pointer, package, executable, and storage root", async () => {
    const { root, directory, binary } = await ownedRuntime();
    const pointer = Path.join(root, "current");
    await rm(pointer);
    await symlink(binary, pointer);
    expect(readManagedCopilotRuntime(root)).toBeUndefined();
    await rm(pointer);
    await writeFile(pointer, "1.0.103/darwin-arm64");
    await rm(binary);
    await symlink(pointer, binary);
    expect(readManagedCopilotRuntime(root)).toBeUndefined();
    await rm(Path.join(directory, "package"), { recursive: true });
    await symlink(root, Path.join(directory, "package"));
    expect(readManagedCopilotRuntime(root)).toBeUndefined();
    const link = Path.join(root, "link");
    await symlink(root, link);
    expect(readManagedCopilotRuntime(link)).toBeUndefined();
  });

  it("prefers configured then compatible managed runtimes, preserving legacy fallback", async () => {
    const { root, binary } = await ownedRuntime();
    const configured = Path.join(root, "custom.js");
    await writeFile(configured, "console.log('1.0.103')");
    const input = {
      managedRoot: root,
      isElectron: true,
      platform: "darwin" as const,
      arch: "arm64",
      isMusl: false,
      env: { PATH: "" },
    };
    expect(resolveCopilotRuntimeInvocation(configured, input)?.source).toBe("configured");
    expect(resolveCopilotRuntimeInvocation("/removed-old-bundle/copilot", input)?.path).toBe(
      binary,
    );
    expect(resolveCopilotRuntimeInvocation("copilot", input)).toEqual({
      path: binary,
      args: [],
      source: "managed",
    });
    expect(
      resolveCopilotRuntimeInvocation("copilot", {
        ...input,
        arch: "x64",
        resolve: () => "/legacy/copilot",
      })?.path,
    ).toBe("/legacy/copilot");
  });
  it("keeps an Intel bridge runtime usable after the app switches from Rosetta to arm64", async () => {
    const { root, binary } = await ownedRuntime("darwin-x64");
    expect(
      resolveCopilotRuntimeInvocation("copilot", {
        managedRoot: root,
        platform: "darwin",
        arch: "arm64",
        isMusl: false,
        env: { PATH: "" },
        isElectron: true,
      })?.path,
    ).toBe(binary);
  });

  it("prefers a marked installation of the app's pinned version for the current target", async () => {
    const { root, binary: current } = await ownedRuntime();
    const pinned = await versionDirectory(root, "1.0.200/darwin-arm64");
    expect(readManagedCopilotRuntime(root, "1.0.200")).toEqual({
      path: pinned.binary,
      version: "1.0.200",
      target: "darwin-arm64",
      directory: pinned.directory,
    });
    expect(readManagedCopilotRuntime(root, "1.0.103")?.path).toBe(current);
    expect(readManagedCopilotRuntime(root)?.path).toBe(current);
  });
  it("falls back to current when the pinned version is missing, unmarked, or another target", async () => {
    const { root, binary: current } = await ownedRuntime();
    expect(readManagedCopilotRuntime(root, "1.0.200")?.path).toBe(current);
    await versionDirectory(root, "1.0.200/darwin-arm64", false);
    expect(readManagedCopilotRuntime(root, "1.0.200")?.path).toBe(current);
    await versionDirectory(root, "1.0.201/darwin-x64");
    expect(readManagedCopilotRuntime(root, "1.0.201")?.path).toBe(current);
    expect(readManagedCopilotRuntime(root, "../1.0.201")?.path).toBe(current);
    await writeFile(Path.join(root, "current"), "missing/darwin-arm64");
    expect(readManagedCopilotRuntime(root, "1.0.200")).toBeUndefined();
    expect(readManagedCopilotRuntime(root, "1.0.200", "darwin-arm64")).toBeUndefined();
  });
  it("finds the pinned version for the host target even without a usable current pointer", async () => {
    const { root } = await ownedRuntime();
    const pinned = await versionDirectory(root, "1.0.200/darwin-arm64");
    const host = await versionDirectory(root, "1.0.200/darwin-x64");
    // Host target wins over the current target; a marked host copy is enough without `current`.
    expect(readManagedCopilotRuntime(root, "1.0.200", "darwin-x64")?.path).toBe(host.binary);
    await rm(Path.join(root, "current"));
    expect(readManagedCopilotRuntime(root)).toBeUndefined();
    expect(readManagedCopilotRuntime(root, "1.0.200")).toBeUndefined();
    expect(readManagedCopilotRuntime(root, "1.0.200", "darwin-arm64")?.path).toBe(pinned.binary);
    await writeFile(Path.join(root, "current"), "../external");
    expect(readManagedCopilotRuntime(root, "1.0.200", "darwin-arm64")?.path).toBe(pinned.binary);
    await rm(Path.join(pinned.directory, ".bigbud-owned"));
    expect(readManagedCopilotRuntime(root, "1.0.200", "darwin-arm64")).toBeUndefined();
    expect(readManagedCopilotRuntime(root, "1.0.200", "../1.0.200")).toBeUndefined();
  });
  it("launches the app's pinned managed runtime after current moved on or disappeared", async () => {
    const { root } = await ownedRuntime();
    const pinned = await versionDirectory(root, `${COPILOT_RUNTIME_VERSION}/darwin-arm64`);
    const resolve = () =>
      resolveCopilotRuntimeInvocation("copilot", {
        managedRoot: root,
        platform: "darwin",
        arch: "arm64",
        isMusl: false,
        env: { PATH: "" },
        isElectron: true,
      });
    const expected = { path: pinned.binary, args: [], source: "managed" };
    expect(resolve()).toEqual(expected);
    await rm(Path.join(root, "current"));
    expect(resolve()).toEqual(expected);
  });
});
