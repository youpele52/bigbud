import { rmSync } from "node:fs";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copyPinnedFile } from "./WorkspaceNativeSandbox.linux.copy.ts";
import { libraryBinds, type ReadOnlyBind } from "./WorkspaceNativeSandbox.linux.libraries.ts";

/** Inside the Linux sandbox the staged payload is always here, read-only. */
export const LINUX_PAYLOAD_DIR = "/payload";

export interface LinuxPayloadContext {
  /** Host payload folder; a preparation step may add files before it is sealed. */
  readonly dir: string;
  /** The program's path inside the sandbox. */
  readonly program: string;
  readonly binds: readonly ReadOnlyBind[];
}

/** Adds provider files to a payload and returns host paths of extra native objects it loads. */
export type LinuxPayloadPrepare = (context: LinuxPayloadContext) => Promise<readonly string[]>;

export interface LinuxPayload extends LinuxPayloadContext {
  readonly release: () => void;
}

interface Entry {
  readonly staged: Promise<LinuxPayloadContext>;
  readonly holder: { dir?: string };
  refs: number;
  used: number;
}

/** Staged copies are large; keep a few for reuse and remove the rest. */
const MAX_ENTRIES = 4;
const MAX_PROGRAM_BYTES = 1024 * 1024 * 1024;
const MAX_COMPANION_BYTES = 64 * 1024 * 1024;
const MAX_COMPANIONS = 16;
const COMPANION = /^[A-Za-z0-9_][\w.-]{0,127}$/u;
const entries = new Map<string, Entry>();
let exitHook = false;

function refused(): never {
  throw new Error("Unqualified Linux sandbox payload.");
}

function removeEntry(key: string, entry: Entry) {
  if (entries.get(key) === entry) entries.delete(key);
  if (entry.holder.dir) void rm(entry.holder.dir, { recursive: true, force: true, maxRetries: 3 });
}

function evict() {
  const idle = [...entries].filter(([, entry]) => entry.refs === 0);
  idle.sort(([, a], [, b]) => a.used - b.used);
  while (entries.size >= MAX_ENTRIES && idle.length) removeEntry(...idle.shift()!);
}

/** Removes every cached payload now; runs at process exit and as a test seam. */
export function clearLinuxPayloads() {
  for (const [key, entry] of entries) {
    entries.delete(key);
    if (entry.holder.dir) rmSync(entry.holder.dir, { recursive: true, force: true });
  }
}

async function identityOf(file: string) {
  const current = await stat(file, { bigint: true });
  return `${current.dev}:${current.ino}:${current.size}:${current.mtimeNs}:${current.ctimeNs}`;
}

async function build(
  input: StageInput,
  key: string,
  arch: string,
  holder: { dir?: string },
): Promise<LinuxPayloadContext> {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "bigbud-linux-payload-"));
  holder.dir = dir;
  const target = join(dir, input.name);
  const pinned = await copyPinnedFile(input.binary, target, {
    arch,
    mode: 0o500,
    maxBytes: MAX_PROGRAM_BYTES,
  });
  const identities = [pinned.identity];
  // Files the runtime finds next to its own executable (`/proc/self/exe`), never app resources.
  for (const name of input.companions ?? []) {
    const copy = await copyPinnedFile(join(dirname(input.binary), name), join(dir, name), {
      mode: 0o400,
      maxBytes: MAX_COMPANION_BYTES,
    });
    identities.push(copy.identity);
  }
  if (!key.endsWith(`\0${identities.join("\0")}`)) refused();
  const interpreter = pinned.elf?.interpreter;
  const program = `${LINUX_PAYLOAD_DIR}/${input.name}`;
  const binds = interpreter ? await libraryBinds(interpreter, [target], arch, dir) : [];
  const extras = (await input.prepare?.({ dir, program, binds })) ?? [];
  if (!extras.length) return { dir, program, binds };
  if (!interpreter) refused();
  return { dir, program, binds: await libraryBinds(interpreter, [target, ...extras], arch, dir) };
}

/** A cached copy that a temporary-file cleaner removed or anyone changed is staged again. */
async function intact(staged: LinuxPayloadContext, name: string) {
  const copy = await stat(join(staged.dir, name)).catch(() => undefined);
  return (
    !!copy && copy.isFile() && copy.uid === process.getuid?.() && (copy.mode & 0o777) === 0o500
  );
}

interface StageInput {
  readonly binary: string;
  readonly name: string;
  /** Plain file names in the executable's own folder, staged beside it (for example ICU data). */
  readonly companions?: readonly string[];
  readonly prepare?: LinuxPayloadPrepare;
  readonly arch?: string;
}

/**
 * Stages a pinned Linux executable as a read-only sandbox payload: a private copy at
 * `/payload/<name>`, any companion files beside it, the exact library files its
 * loader resolves, and anything a provider's `prepare` step adds. Payloads are
 * cached per executable and companion identity and removed on eviction or exit.
 */
export async function stageLinuxPayload(input: StageInput, retry = true): Promise<LinuxPayload> {
  const arch = input.arch ?? process.arch;
  const companions = input.companions ?? [];
  if (
    !/^[a-z][a-z0-9-]{0,31}$/u.test(input.name) ||
    companions.length > MAX_COMPANIONS ||
    companions.some((name) => !COMPANION.test(name) || name === input.name)
  )
    refused();
  const folder = dirname(input.binary);
  const identities = [input.binary, ...companions.map((name) => join(folder, name))];
  const pinned = await Promise.all(identities.map(identityOf));
  const key = `${input.name}\0${input.binary}\0${pinned.join("\0")}`;
  let entry = entries.get(key);
  if (!entry) {
    evict();
    const holder: { dir?: string } = {};
    entry = { staged: build(input, key, arch, holder), refs: 0, used: 0, holder };
    if (entries.size < MAX_ENTRIES) entries.set(key, entry);
    if (!exitHook) {
      exitHook = true;
      process.once("exit", clearLinuxPayloads);
    }
  }
  const current = entry;
  current.refs++;
  current.used = performance.now();
  let staged: LinuxPayloadContext;
  try {
    staged = await current.staged;
    if (!(await intact(staged, input.name))) refused();
  } catch (error) {
    current.refs--;
    const reused = entries.get(key) === current;
    removeEntry(key, current);
    if (retry && reused && current.refs === 0) return stageLinuxPayload(input, false);
    throw error;
  }
  let released = false;
  return {
    ...staged,
    release: () => {
      if (released) return;
      released = true;
      current.refs--;
      if (current.refs === 0 && entries.get(key) !== current) removeEntry(key, current);
    },
  };
}
