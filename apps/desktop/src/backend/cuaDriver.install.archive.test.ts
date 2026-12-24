import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertContainedTree,
  assertManagedExecutable,
  assertSafeArchiveMemberNames,
  readExecutableArchitectures,
} from "./cuaDriver.install.archive";
import { acquireInstallLock, InstallLockBusyError } from "./cuaDriver.install.lock";

const directories: string[] = [];
function tempDir(): string {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "bigbud-cua-archive-"));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  for (const directory of directories.splice(0)) {
    FS.rmSync(directory, { recursive: true, force: true });
  }
});

function header(build: (buffer: Buffer) => void, size = 4096): Buffer {
  const buffer = Buffer.alloc(size);
  build(buffer);
  return buffer;
}

const MACH_O_ARM64 = header((b) => {
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(0x0100000c, 4);
});
const MACH_O_UNIVERSAL = header((b) => {
  b.writeUInt32BE(0xcafebabe, 0);
  b.writeUInt32BE(2, 4);
  b.writeUInt32BE(0x01000007, 8);
  b.writeUInt32BE(0x0100000c, 28);
});
const ELF_X64 = header((b) => {
  b.writeUInt32BE(0x7f454c46, 0);
  b[5] = 1;
  b.writeUInt16LE(62, 18);
});
const PE_ARM64 = header((b) => {
  b.writeUInt16LE(0x5a4d, 0);
  b.writeUInt32LE(0x80, 0x3c);
  b.writeUInt32LE(0x00004550, 0x80);
  b.writeUInt16LE(0xaa64, 0x84);
});

function writeBinary(contents: Buffer, mode = 0o755): string {
  const path = Path.join(tempDir(), "cua-driver");
  FS.writeFileSync(path, contents, { mode });
  return path;
}

describe("archive member safety", () => {
  it.each(["../escape", "a/../../b", "/etc/passwd", "C:\\x", "\\\\server\\x", "a\\..\\b", ""])(
    "rejects %j",
    (name) => {
      expect(() => assertSafeArchiveMemberNames([name])).toThrow();
    },
  );

  it("accepts nested relative members and rejects an empty archive", () => {
    expect(() => assertSafeArchiveMemberNames(["cua-driver", "dir/", "dir/a..b"])).not.toThrow();
    expect(() => assertSafeArchiveMemberNames([])).toThrow("empty");
  });

  it.skipIf(process.platform === "win32")("rejects escaping and dangling links", () => {
    const root = tempDir();
    FS.writeFileSync(Path.join(root, "inside"), "x");
    FS.symlinkSync("inside", Path.join(root, "ok"));
    expect(() => assertContainedTree(root)).not.toThrow();
    FS.symlinkSync(tempDir(), Path.join(root, "out"));
    expect(() => assertContainedTree(root)).toThrow("escapes");
    FS.unlinkSync(Path.join(root, "out"));
    FS.symlinkSync("missing", Path.join(root, "dangling"));
    expect(() => assertContainedTree(root)).toThrow("dangling");
  });
});

describe("managed executable checks", () => {
  it("reads Mach-O, universal, ELF and PE architectures", () => {
    expect(readExecutableArchitectures(writeBinary(MACH_O_ARM64))).toEqual({
      format: "mach-o",
      architectures: ["arm64"],
    });
    expect(readExecutableArchitectures(writeBinary(MACH_O_UNIVERSAL))?.architectures).toEqual([
      "x64",
      "arm64",
    ]);
    expect(readExecutableArchitectures(writeBinary(ELF_X64))).toEqual({
      format: "elf",
      architectures: ["x64"],
    });
    expect(readExecutableArchitectures(writeBinary(PE_ARM64))).toEqual({
      format: "pe",
      architectures: ["arm64"],
    });
    expect(readExecutableArchitectures(writeBinary(Buffer.from("#!/bin/sh\n")))).toBeNull();
  });

  it("requires this platform's format and architecture", () => {
    expect(() =>
      assertManagedExecutable(writeBinary(MACH_O_UNIVERSAL), "darwin", "x64"),
    ).not.toThrow();
    expect(() => assertManagedExecutable(writeBinary(MACH_O_ARM64), "darwin", "x64")).toThrow(
      "does not support x64",
    );
    expect(() => assertManagedExecutable(writeBinary(ELF_X64), "darwin", "arm64")).toThrow(
      "not a darwin binary",
    );
    expect(() => assertManagedExecutable(writeBinary(PE_ARM64), "win32", "arm64")).not.toThrow();
  });

  it.skipIf(process.platform === "win32")("rejects non-executable and linked binaries", () => {
    expect(() => assertManagedExecutable(writeBinary(ELF_X64, 0o644), "linux", "x64")).toThrow(
      "not executable",
    );
    const target = writeBinary(ELF_X64);
    const link = Path.join(tempDir(), "link");
    FS.symlinkSync(target, link);
    expect(() => assertManagedExecutable(link, "linux", "x64")).toThrow("regular file");
  });
});

describe("cross-process install lock", () => {
  it("excludes a second owner until released", () => {
    const lockPath = Path.join(tempDir(), "install.lock");
    const release = acquireInstallLock(lockPath);
    expect(() => acquireInstallLock(lockPath)).toThrow(InstallLockBusyError);
    release();
    acquireInstallLock(lockPath)();
    expect(FS.existsSync(lockPath)).toBe(false);
  });

  it("breaks a lock whose owner exited, never one whose owner is alive", () => {
    const lockPath = Path.join(tempDir(), "install.lock");
    const writeOwner = (pid: number, acquiredAt: number) => {
      FS.mkdirSync(lockPath, { recursive: true });
      FS.writeFileSync(
        Path.join(lockPath, "owner.json"),
        JSON.stringify({ pid, token: "stale", acquiredAt }),
      );
    };
    writeOwner(2 ** 22 + 12_345, Date.now());
    acquireInstallLock(lockPath)();
    expect(FS.existsSync(lockPath)).toBe(false);
    writeOwner(process.ppid, Date.now() - 31 * 60_000);
    expect(() => acquireInstallLock(lockPath)).toThrow(InstallLockBusyError);
  });

  it("never removes a lock another owner took over", () => {
    const lockPath = Path.join(tempDir(), "install.lock");
    const release = acquireInstallLock(lockPath);
    FS.writeFileSync(
      Path.join(lockPath, "owner.json"),
      JSON.stringify({ pid: process.ppid, token: "newer", acquiredAt: Date.now() }),
    );
    release();
    expect(FS.existsSync(lockPath)).toBe(true);
  });
});
