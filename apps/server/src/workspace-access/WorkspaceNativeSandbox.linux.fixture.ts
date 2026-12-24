/** ELF `e_machine` for this process, so synthetic payloads pass the host pin. */
export const hostMachine = process.arch === "x64" ? 62 : 183;

/** A minimal ELF64 header, optionally with one PT_INTERP program header. */
export function syntheticElf({
  machine = 183,
  type = 2,
  elfClass = 2,
  interpreter,
}: {
  machine?: number;
  type?: number;
  elfClass?: number;
  interpreter?: Buffer;
} = {}) {
  const header = Buffer.alloc(64);
  header.writeUInt32BE(0x7f454c46, 0);
  header[4] = elfClass;
  header[5] = 1;
  header[6] = 1;
  header.writeUInt16LE(type, 16);
  header.writeUInt16LE(machine, 18);
  header.writeBigUInt64LE(64n, 32);
  header.writeUInt16LE(56, 54);
  header.writeUInt16LE(interpreter ? 1 : 0, 56);
  if (!interpreter) return header;
  const program = Buffer.alloc(56);
  program.writeUInt32LE(3, 0);
  program.writeBigUInt64LE(120n, 8);
  program.writeBigUInt64LE(BigInt(interpreter.length), 32);
  return Buffer.concat([header, program, interpreter]);
}
