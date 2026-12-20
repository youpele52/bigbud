import { constants } from "node:fs";
import { chmod, open } from "node:fs/promises";
import { type ElfFacts, readElf, trustedFile } from "./WorkspaceNativeSandbox.linux.elf.ts";

const CHUNK = 1024 * 1024;

function refused(): never {
  throw new Error("Unqualified Linux sandbox payload.");
}

export interface PinnedCopy {
  /** The ELF facts when the copy was required to be an ELF object for the architecture. */
  readonly elf: ElfFacts | undefined;
  /** Device, inode, size and change times of the source, as copied. */
  readonly identity: string;
}

/**
 * Copies a trusted host file from the descriptor that was checked, so the bytes that
 * run are exactly the bytes that qualified, and refuses if the source changed while
 * it was copied. With `arch`, the source must be an ELF object for that architecture.
 */
export async function copyPinnedFile(
  file: string,
  target: string,
  options: { readonly arch?: string; readonly mode: number; readonly maxBytes: number },
): Promise<PinnedCopy> {
  const source = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await source.stat({ bigint: true });
    const checked = await source.stat();
    if (!trustedFile(checked) || checked.size > options.maxBytes) refused();
    const elf = options.arch === undefined ? undefined : readElf(source.fd, options.arch);
    if (options.arch !== undefined && !elf) refused();
    const output = await open(target, "wx", 0o700);
    try {
      const buffer = Buffer.alloc(CHUNK);
      let position = 0;
      while (true) {
        const { bytesRead } = await source.read(buffer, 0, CHUNK, position);
        if (bytesRead === 0) break;
        await output.write(buffer, 0, bytesRead, position);
        position += bytesRead;
      }
      const after = await source.stat({ bigint: true });
      if (
        BigInt(position) !== before.size ||
        after.size !== before.size ||
        after.mtimeNs !== before.mtimeNs ||
        after.ctimeNs !== before.ctimeNs
      )
        refused();
    } finally {
      await output.close();
    }
    await chmod(target, options.mode);
    return {
      elf,
      identity: `${before.dev}:${before.ino}:${before.size}:${before.mtimeNs}:${before.ctimeNs}`,
    };
  } finally {
    await source.close();
  }
}
