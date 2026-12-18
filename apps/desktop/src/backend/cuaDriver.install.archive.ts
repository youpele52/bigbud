import * as FS from "node:fs";
import * as Path from "node:path";

type Architecture = "arm64" | "x64";
type ExecutableFormat = "mach-o" | "elf" | "pe";

const MACH_O_CPU: Record<number, Architecture> = { 0x0100000c: "arm64", 0x01000007: "x64" };
const ELF_MACHINE: Record<number, Architecture> = { 183: "arm64", 62: "x64" };
const PE_MACHINE: Record<number, Architecture> = { 0xaa64: "arm64", 0x8664: "x64" };
const HEADER_BYTES = 4096;

/**
 * Reject archive member names that could leave the extraction directory: absolute or drive
 * paths, `..` segments (with either separator), and NUL bytes. Listed before extraction.
 */
export function assertSafeArchiveMemberNames(names: readonly string[]): void {
  if (names.length === 0) throw new Error("Computer Use runtime archive is empty.");
  for (const name of names) {
    const segments = name.split(/[\\/]+/);
    if (
      name.length === 0 ||
      name.includes("\0") ||
      name.startsWith("/") ||
      name.startsWith("\\") ||
      /^[A-Za-z]:/.test(name) ||
      segments.includes("..")
    ) {
      throw new Error(
        `Computer Use runtime archive has an unsafe member: ${JSON.stringify(name)}.`,
      );
    }
  }
}

/**
 * After extraction: every entry must be a directory, regular file or a symlink that resolves
 * inside `root`. Anything else (devices, FIFOs, escaping or dangling links) is rejected.
 */
export function assertContainedTree(root: string): void {
  const realRoot = FS.realpathSync(root);
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of FS.readdirSync(directory, { withFileTypes: true })) {
      const entryPath = Path.join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
        continue;
      }
      if (entry.isFile()) continue;
      if (entry.isSymbolicLink()) {
        let target: string;
        try {
          target = FS.realpathSync(entryPath);
        } catch {
          throw new Error(`Computer Use runtime archive has a dangling link: ${entry.name}.`);
        }
        const relative = Path.relative(realRoot, target);
        if (relative.startsWith("..") || Path.isAbsolute(relative)) {
          throw new Error(
            `Computer Use runtime archive link escapes its directory: ${entry.name}.`,
          );
        }
        continue;
      }
      throw new Error(`Computer Use runtime archive has an unsupported entry: ${entry.name}.`);
    }
  }
}

function pick(table: Record<number, Architecture>, values: number[]): Architecture[] {
  return values.flatMap((value) => (table[value] ? [table[value]] : []));
}

function readHeader(filePath: string, offset = 0, length = HEADER_BYTES): Buffer {
  const descriptor = FS.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = FS.readSync(descriptor, buffer, 0, length, offset);
    return buffer.subarray(0, read);
  } finally {
    FS.closeSync(descriptor);
  }
}

/** The executable format and architectures in a binary's header; `null` when unrecognised. */
export function readExecutableArchitectures(
  filePath: string,
): { readonly format: ExecutableFormat; readonly architectures: Architecture[] } | null {
  const header = readHeader(filePath);
  if (header.length < 64) return null;
  if (header.readUInt32LE(0) === 0xfeedfacf) {
    return { format: "mach-o", architectures: pick(MACH_O_CPU, [header.readUInt32LE(4)]) };
  }
  const fatMagic = header.readUInt32BE(0);
  if (fatMagic === 0xcafebabe || fatMagic === 0xcafebabf) {
    const entrySize = fatMagic === 0xcafebabe ? 20 : 32;
    const count = Math.min(header.readUInt32BE(4), Math.floor((header.length - 8) / entrySize));
    const cpus = Array.from({ length: count }, (_, index) =>
      header.readUInt32BE(8 + index * entrySize),
    );
    return { format: "mach-o", architectures: pick(MACH_O_CPU, cpus) };
  }
  if (header.readUInt32BE(0) === 0x7f454c46) {
    const machine = header[5] === 2 ? header.readUInt16BE(18) : header.readUInt16LE(18);
    return { format: "elf", architectures: pick(ELF_MACHINE, [machine]) };
  }
  if (header.readUInt16LE(0) === 0x5a4d) {
    const peOffset = header.readUInt32LE(0x3c);
    const pe = readHeader(filePath, peOffset, 6);
    if (pe.length < 6 || pe.readUInt32LE(0) !== 0x00004550) return null;
    return { format: "pe", architectures: pick(PE_MACHINE, [pe.readUInt16LE(4)]) };
  }
  return null;
}

const PLATFORM_FORMAT: Partial<Record<NodeJS.Platform, ExecutableFormat>> = {
  darwin: "mach-o",
  linux: "elf",
  win32: "pe",
};

/**
 * The selected executable must be a non-empty regular file (not a link), executable on POSIX,
 * in this platform's format and containing this process's architecture.
 */
export function assertManagedExecutable(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): void {
  const stat = FS.lstatSync(filePath);
  if (!stat.isFile() || stat.size === 0) {
    throw new Error("Computer Use runtime executable is not a regular file.");
  }
  if (platform !== "win32" && (stat.mode & 0o111) === 0) {
    throw new Error("Computer Use runtime executable is not executable.");
  }
  const detected = readExecutableArchitectures(filePath);
  if (!detected || detected.format !== PLATFORM_FORMAT[platform]) {
    throw new Error(`Computer Use runtime executable is not a ${platform} binary.`);
  }
  if (!detected.architectures.includes(arch as Architecture)) {
    throw new Error(`Computer Use runtime executable does not support ${arch}.`);
  }
}
