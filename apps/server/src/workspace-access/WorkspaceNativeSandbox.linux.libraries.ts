import { execFile } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { promisify } from "node:util";
import { copyPinnedFile } from "./WorkspaceNativeSandbox.linux.copy.ts";
import { inspectLinuxFile } from "./WorkspaceNativeSandbox.linux.elf.ts";

/** One `--ro-bind` for the Linux launcher: a host file mounted read-only at `inside`. */
export interface ReadOnlyBind {
  readonly host: string;
  readonly inside: string;
}

/** The launcher accepts at most 64 binds; leave room so a launch never hits the cap. */
const MAX_BINDS = 60;
const LIST_TIMEOUT_MS = 10_000;
/** Bounds for a closure staged as library folders (Electron loads about 100 objects). */
const MAX_STAGED_LIBRARIES = 256;
const MAX_STAGED_DIRS = 8;
const MAX_LIBRARY_BYTES = 256 * 1024 * 1024;
/** The launcher refuses binds under these; a library there could not be mounted anyway. */
const RESERVED = ["/payload", "/state", "/dev", "/proc", "/sys"];
const muslArch: Partial<Record<string, string>> = { x64: "x86_64", arm64: "aarch64" };

function refused(): never {
  throw new Error("Unqualified Linux library closure.");
}

const exactPath = (path: string) =>
  isAbsolute(path) &&
  normalize(path) === path &&
  !path.endsWith("/") &&
  !path.includes("\0") &&
  !RESERVED.some((dir) => path === dir || path.startsWith(`${dir}/`));

/** A pinned shared object at the exact path the sandboxed loader will open. */
function bindFor(inside: string, arch: string): ReadOnlyBind {
  if (!exactPath(inside)) refused();
  const host = realpathSync(inside);
  if (!inspectLinuxFile(host, arch)) refused();
  return { host, inside };
}

/** The loader's search configuration only lists library paths; it is root-owned data. */
function configBind(inside: string): ReadOnlyBind {
  const host = realpathSync(inside);
  const stat = statSync(host);
  if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o022) !== 0) refused();
  return { host, inside };
}

/**
 * Parses the host loader's `--list` output (glibc and musl share the shape). Every
 * loaded object must resolve to an absolute path; `not found` or an unknown line
 * refuses the whole closure.
 */
export function parseLoaderList(output: string): readonly string[] {
  const paths: string[] = [];
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const mapped = /^\S+ => (\/\S+) \(0x[0-9a-f]+\)$/u.exec(line);
    const direct = /^(\/\S+) \(0x[0-9a-f]+\)$/u.exec(line);
    if (mapped) paths.push(mapped[1]!);
    else if (direct) paths.push(direct[1]!);
    // The kernel's vDSO, and the program itself (nameless when the loader runs it directly).
    else if (!/^(?:linux-(?:vdso|gate)[\w.]*\.so\.1 )?\(0x[0-9a-f]+\)$/u.test(line)) refused();
  }
  return paths;
}

/**
 * A closure too large for one bind per file is staged instead: a pinned copy of
 * exactly the resolved objects of each library folder, bound read-only at that
 * folder. Still never a host library folder itself.
 */
export async function stagedLibraryFolders(
  loader: ReadOnlyBind,
  objects: readonly ReadOnlyBind[],
  stage: string,
  arch: string,
) {
  const folders = new Map<string, ReadOnlyBind[]>();
  for (const file of objects) {
    const folder = dirname(file.inside);
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  // The loader stays a file bind unless its folder is staged anyway.
  const loaderFolder = folders.get(dirname(loader.inside));
  if (loaderFolder) loaderFolder.push(loader);
  const inside = [...folders.keys()].toSorted();
  const nested = (path: string) => inside.some((dir) => path.startsWith(`${dir}/`));
  if (
    objects.length > MAX_STAGED_LIBRARIES ||
    inside.length > MAX_STAGED_DIRS ||
    inside.includes("/") ||
    // A bind inside a read-only folder bind could not get its mount point.
    inside.some(nested) ||
    (!loaderFolder && nested(loader.inside))
  )
    refused();
  const binds: ReadOnlyBind[] = loaderFolder ? [] : [loader];
  for (const [index, dir] of inside.entries()) {
    const host = join(stage, String(index));
    await mkdir(host, { recursive: true, mode: 0o700 });
    for (const file of folders.get(dir)!)
      await copyPinnedFile(file.host, join(host, basename(file.inside)), {
        arch,
        mode: 0o500,
        maxBytes: MAX_LIBRARY_BYTES,
      });
    binds.push({ host, inside: dir });
  }
  return binds;
}

/**
 * The read-only binds a dynamically linked program needs inside the Linux sandbox:
 * its interpreter, each shared object the host's own loader resolves for `objects`
 * (the program and any native addons it loads), and the loader's search
 * configuration, all at the exact host paths so the sandboxed loader resolves the
 * same files. Objects inside `payload` are already in the sandbox at `/payload`.
 * Never a host library directory, the project, the home folder or app resources;
 * a closure over the bind limit is staged as folders under `payload/.libraries`.
 */
export async function libraryBinds(
  interpreter: string,
  objects: readonly string[],
  arch: string = process.arch,
  payload?: string,
): Promise<readonly ReadOnlyBind[]> {
  const binds = new Map<string, ReadOnlyBind>();
  const add = (bind: ReadOnlyBind) => {
    const existing = binds.get(bind.inside);
    if (existing && existing.host !== bind.host) refused();
    binds.set(bind.inside, bind);
  };
  const loader = bindFor(interpreter, arch);
  add(loader);
  for (const object of objects) {
    const { stdout: output } = await promisify(execFile)(loader.host, ["--list", object], {
      // Nothing from this process's environment may steer the loader.
      env: {},
      encoding: "utf8",
      timeout: LIST_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      killSignal: "SIGKILL",
    });
    for (const path of parseLoaderList(output)) {
      if (payload && path.startsWith(`${payload}/`)) continue;
      add(path === interpreter ? loader : bindFor(path, arch));
    }
  }
  const musl = basename(interpreter).startsWith("ld-musl-");
  const configPath = musl ? `/etc/ld-musl-${muslArch[arch] ?? "unknown"}.path` : "/etc/ld.so.cache";
  const config = existsSync(configPath) ? configBind(configPath) : undefined;
  if (binds.size + (config ? 1 : 0) <= MAX_BINDS)
    return config ? [...binds.values(), config] : [...binds.values()];
  if (!payload) refused();
  const objectBinds = [...binds.values()].filter((bind) => bind !== loader);
  const staged = await stagedLibraryFolders(loader, objectBinds, join(payload, ".libraries"), arch);
  return config ? [...staged, config] : staged;
}
