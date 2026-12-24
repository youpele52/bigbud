import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hostMachine, syntheticElf } from "./WorkspaceNativeSandbox.linux.fixture.ts";
import { stagedLibraryFolders } from "./WorkspaceNativeSandbox.linux.libraries.ts";
import { clearLinuxPayloads, stageLinuxPayload } from "./WorkspaceNativeSandbox.linux.payload.ts";

let root = "";
let binary = "";

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bb-lpayload-")));
  binary = join(root, "electron");
  // Static, so staging never consults a dynamic linker on this host.
  writeFileSync(binary, syntheticElf({ machine: hostMachine }));
  chmodSync(binary, 0o755);
  writeFileSync(join(root, "icudtl.dat"), "icu");
  chmodSync(join(root, "icudtl.dat"), 0o644);
});

afterEach(() => {
  clearLinuxPayloads();
  rmSync(root, { recursive: true, force: true });
});

const stage = (companions: readonly string[]) =>
  stageLinuxPayload({ binary, name: "electron", companions });

describe("payload companions", () => {
  it("stages companions read-only beside the program and restages when one changes", async () => {
    const first = await stage(["icudtl.dat"]);
    expect(readdirSync(first.dir).toSorted()).toEqual(["electron", "icudtl.dat"]);
    expect(statSync(join(first.dir, "icudtl.dat")).mode & 0o777).toBe(0o400);
    const again = await stage(["icudtl.dat"]);
    expect(again.dir).toBe(first.dir);
    first.release();
    again.release();
    writeFileSync(join(root, "icudtl.dat"), "icu-changed");
    const changed = await stage(["icudtl.dat"]);
    expect(changed.dir).not.toBe(first.dir);
    changed.release();
  });

  it("refuses paths, hidden or repeated names and untrusted companions", async () => {
    for (const companions of [
      ["../icudtl.dat"],
      ["resources/app.asar"],
      [".libraries"],
      ["electron"],
    ])
      await expect(stage(companions)).rejects.toThrow(/Unqualified Linux sandbox payload/);
    chmodSync(join(root, "icudtl.dat"), 0o666);
    await expect(stage(["icudtl.dat"])).rejects.toThrow(/Unqualified Linux sandbox payload/);
  });
});

describe("stagedLibraryFolders", () => {
  const library = (name: string) => {
    const path = join(root, name);
    writeFileSync(path, syntheticElf({ machine: hostMachine, type: 3 }));
    chmodSync(path, 0o755);
    return path;
  };

  it("copies exactly the resolved objects of each folder; the loader stays a file bind", async () => {
    const loader = { host: library("ld.so"), inside: "/lib/ld-linux.so.1" };
    const objects = [
      { host: library("a.so"), inside: "/lib/multiarch/liba.so.1" },
      { host: library("b.so"), inside: "/lib/multiarch/libb.so.2" },
      { host: library("c.so"), inside: "/usr/lib/multiarch/libc.so.3" },
    ];
    const target = join(root, "stage");
    mkdirSync(target);
    const binds = await stagedLibraryFolders(loader, objects, target, process.arch);
    expect(binds).toEqual([
      loader,
      { host: join(target, "0"), inside: "/lib/multiarch" },
      { host: join(target, "1"), inside: "/usr/lib/multiarch" },
    ]);
    expect(readdirSync(join(target, "0")).toSorted()).toEqual(["liba.so.1", "libb.so.2"]);
    expect(readdirSync(join(target, "1"))).toEqual(["libc.so.3"]);
  });

  it("stages the loader with its folder, and refuses nested folders or a foreign object", async () => {
    const target = join(root, "stage");
    const loader = { host: library("ld.so"), inside: "/lib64/ld-linux.so.2" };
    const same = [{ host: library("a.so"), inside: "/lib64/liba.so.1" }];
    expect(await stagedLibraryFolders(loader, same, target, process.arch)).toEqual([
      { host: join(target, "0"), inside: "/lib64" },
    ]);
    expect(readdirSync(join(target, "0")).toSorted()).toEqual(["ld-linux.so.2", "liba.so.1"]);
    const nested = [
      { host: library("b.so"), inside: "/usr/lib/libb.so" },
      { host: library("c.so"), inside: "/usr/lib/sub/libc.so" },
    ];
    await expect(
      stagedLibraryFolders(loader, nested, join(root, "n"), process.arch),
    ).rejects.toThrow(/closure/);
    writeFileSync(
      join(root, "foreign.so"),
      syntheticElf({ machine: hostMachine === 62 ? 183 : 62 }),
    );
    const foreign = [{ host: join(root, "foreign.so"), inside: "/opt/lib/libf.so" }];
    await expect(
      stagedLibraryFolders(loader, foreign, join(root, "f"), process.arch),
    ).rejects.toThrow(/Unqualified/);
  });
});
