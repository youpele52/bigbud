import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { linuxNativeExecutable, readElf } from "./WorkspaceNativeSandbox.linux.elf.ts";
import { syntheticElf } from "./WorkspaceNativeSandbox.linux.fixture.ts";
import { parseLoaderList } from "./WorkspaceNativeSandbox.linux.libraries.ts";

const X64 = 62;

let root = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bigbud-linux-elf-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function facts(bytes: Buffer, arch: string) {
  const file = join(root, "program");
  writeFileSync(file, bytes);
  const fd = openSync(file, "r");
  try {
    return readElf(fd, arch);
  } finally {
    closeSync(fd);
  }
}

describe("readElf", () => {
  it("accepts a static executable for the process architecture", () => {
    expect(facts(syntheticElf(), "arm64")).toEqual({ interpreter: undefined });
    expect(facts(syntheticElf({ machine: X64, type: 3 }), "x64")).toEqual({
      interpreter: undefined,
    });
  });

  it("reads the dynamic linker of a dynamically linked executable", () => {
    const interpreter = Buffer.from("/lib/ld-linux-aarch64.so.1\0");
    expect(facts(syntheticElf({ interpreter }), "arm64")).toEqual({
      interpreter: "/lib/ld-linux-aarch64.so.1",
    });
  });

  it.each([
    ["another architecture", syntheticElf({ machine: X64 }), "arm64"],
    ["an unsupported architecture", syntheticElf(), "ia32"],
    ["a 32-bit file", syntheticElf({ elfClass: 1 }), "arm64"],
    ["a relocatable object", syntheticElf({ type: 1 }), "arm64"],
    ["a Mach-O executable", Buffer.from("cffaedfe0c0000010000000002000000", "hex"), "arm64"],
    ["a relative interpreter", syntheticElf({ interpreter: Buffer.from("ld.so\0") }), "arm64"],
    [
      "an interpreter with an embedded NUL",
      syntheticElf({ interpreter: Buffer.from("/lib/ld\0x.so\0") }),
      "arm64",
    ],
    [
      "an unterminated interpreter",
      syntheticElf({ interpreter: Buffer.from("/lib/ld.so") }),
      "arm64",
    ],
  ])("refuses %s", (_label, bytes, arch) => {
    expect(facts(bytes, arch)).toBeUndefined();
  });
});

describe("linuxNativeExecutable", () => {
  const install = (path: string, mode: number) => {
    writeFileSync(path, syntheticElf());
    chmodSync(path, mode);
    return path;
  };

  it("pins a trusted executable outside the project", () => {
    mkdirSync(join(root, "project"));
    const binary = install(join(root, "codex"), 0o755);
    expect(linuxNativeExecutable(binary, join(root, "project"), "arm64")).toBe(binary);
  });

  it("refuses a project, group- or world-writable, or foreign executable", () => {
    mkdirSync(join(root, "project"));
    const inside = install(join(root, "project", "codex"), 0o755);
    expect(linuxNativeExecutable(inside, join(root, "project"), "arm64")).toBeUndefined();
    const writable = install(join(root, "writable"), 0o775);
    expect(linuxNativeExecutable(writable, join(root, "project"), "arm64")).toBeUndefined();
    const binary = install(join(root, "codex"), 0o755);
    expect(linuxNativeExecutable(binary, join(root, "project"), "x64")).toBeUndefined();
  });
});

describe("parseLoaderList", () => {
  it("reads glibc output, including the nameless program line and the vDSO", () => {
    const output = [
      "\t (0x0000000000200000)",
      "\tlinux-vdso.so.1 (0x0000ffffaad89000)",
      "\tlibc.so.6 => /lib/aarch64-linux-gnu/libc.so.6 (0x0000ffffaab60000)",
      "\t/lib/ld-linux-aarch64.so.1 (0x0000ffffaad40000)",
      "",
    ].join("\n");
    expect(parseLoaderList(output)).toEqual([
      "/lib/aarch64-linux-gnu/libc.so.6",
      "/lib/ld-linux-aarch64.so.1",
    ]);
  });

  it("reads musl output", () => {
    const output = [
      "\t/lib/ld-musl-aarch64.so.1 (0x7f0000000000)",
      "\tlibc.musl-aarch64.so.1 => /lib/ld-musl-aarch64.so.1 (0x7f0000000000)",
    ].join("\n");
    expect(parseLoaderList(output)).toEqual([
      "/lib/ld-musl-aarch64.so.1",
      "/lib/ld-musl-aarch64.so.1",
    ]);
  });

  it.each([
    ["a missing library", "\tlibfoo.so.1 => not found"],
    ["a relative path", "\tlibfoo.so.1 => lib/libfoo.so.1 (0x1000)"],
    ["an unknown line", "\tstatically linked"],
  ])("refuses %s", (_label, output) => {
    expect(() => parseLoaderList(output)).toThrow(/library closure/);
  });
});
