import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { relative, sep } from "node:path";
import { resolveCommandPath } from "../utils/commandPath.ts";

/** ELF `e_machine` values for the architectures the Linux launcher is built for. */
const machines: Partial<Record<string, number>> = { x64: 62, arm64: 183 };
const PT_INTERP = 3;
const MAX_PROGRAM_HEADERS = 128;
const MAX_INTERPRETER_BYTES = 4096;

export interface ElfFacts {
  /** The `PT_INTERP` dynamic linker path, or undefined for a static executable. */
  readonly interpreter: string | undefined;
}

/** Owned by root or this user and not group or world writable, like the macOS pin. */
export function trustedFile(stat: Stats) {
  return (
    stat.isFile() &&
    (stat.uid === 0 || stat.uid === process.getuid?.()) &&
    (stat.mode & 0o022) === 0
  );
}

const readExactly = (fd: number, length: number, position: number) => {
  const buffer = Buffer.alloc(length);
  return readSync(fd, buffer, 0, length, position) === length ? buffer : undefined;
};

/**
 * Reads an open file's ELF facts. Only a 64-bit little-endian executable or shared
 * object (`ET_EXEC` or `ET_DYN`) for `arch` qualifies; anything else is undefined.
 */
export function readElf(fd: number, arch: string = process.arch): ElfFacts | undefined {
  const header = readExactly(fd, 64, 0);
  if (
    !header ||
    header.readUInt32BE(0) !== 0x7f454c46 ||
    header[4] !== 2 ||
    header[5] !== 1 ||
    header[6] !== 1
  )
    return;
  const type = header.readUInt16LE(16);
  if ((type !== 2 && type !== 3) || header.readUInt16LE(18) !== machines[arch]) return;
  const offset = header.readBigUInt64LE(32);
  const size = header.readUInt16LE(54);
  const count = header.readUInt16LE(56);
  if (size < 56 || count > MAX_PROGRAM_HEADERS || offset > 1n << 30n) return;
  const table = readExactly(fd, size * count, Number(offset));
  if (!table) return;
  let interpreter: string | undefined;
  for (let index = 0; index < count; index++) {
    const entry = index * size;
    if (table.readUInt32LE(entry) !== PT_INTERP) continue;
    const at = table.readBigUInt64LE(entry + 8);
    const length = table.readBigUInt64LE(entry + 32);
    if (interpreter !== undefined || length < 2n || length > BigInt(MAX_INTERPRETER_BYTES)) return;
    const bytes = readExactly(fd, Number(length), Number(at));
    if (!bytes || bytes.at(-1) !== 0 || bytes.indexOf(0) !== bytes.length - 1) return;
    interpreter = bytes.subarray(0, -1).toString("latin1");
    if (!interpreter.startsWith("/")) return;
  }
  return { interpreter };
}

/** Opens `file` without following a final link and returns its pinned facts, or undefined. */
export function inspectLinuxFile(file: string, arch: string = process.arch) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!trustedFile(stat)) return;
    const elf = readElf(fd, arch);
    return elf && { stat, elf };
  } finally {
    closeSync(fd);
  }
}

/**
 * The Linux counterpart of the macOS `nativeExecutable` pin: the user's installed
 * executable, resolved outside the project, opened without following links, owned
 * by root or this user, not group or world writable, and an ELF64 executable for
 * this process's architecture. The provider version and sandbox are checked
 * separately over the spawned process's own stdio.
 */
export function linuxNativeExecutable(path: string, project: string, arch: string = process.arch) {
  const executable = resolveCommandPath(path);
  if (!executable) return;
  const file = realpathSync(executable);
  if (!relative(project, file).startsWith(`..${sep}`)) return;
  return inspectLinuxFile(file, arch) ? file : undefined;
}
