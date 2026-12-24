import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import {
  nativeExecutable,
  privateProfile,
} from "../../../workspace-access/WorkspaceNativeSandbox.ts";
import { spawnLinuxPrivatePi } from "./Adapter.destination.linux.ts";
import { privatePiPort, refused, stageSdk } from "./Adapter.destination.sdk.ts";

const nodeDigest = "50a13878f7d4953c170d7432ca06f28ff0a2b1fb565d5962fa49db7ad4d1ec6b";
const sandbox = "/usr/bin/sandbox-exec";

// Paths are pinned Cellar files matched by a strict charset below: never quote-bearing.
const literals = (paths: Iterable<string>) =>
  Array.from(paths, (path) => `(literal "${path}")`).join(" ");

// Homebrew Node uses dynamic libraries. Admit only the exact already-loaded,
// pinned Mach-O closure, never a library search directory or project modules.
export async function pinnedNodeProfile(binary: string, project: string) {
  const { sharedObjects } = process.report.getReport() as { sharedObjects: string[] };
  const files = sharedObjects
    .filter(
      (file) =>
        file === binary || (file.startsWith("/opt/homebrew/Cellar/") && file.endsWith(".dylib")),
    )
    .toSorted();
  if (files.length !== 19 || !files.includes(binary)) refused();
  const aliases = new Set<string>();
  const hash = createHash("sha256");
  for (const file of files) {
    const parts = /^\/opt\/homebrew\/Cellar\/([\w@.-]+)\/([\w.-]+)\/(?:lib|bin)\/([\w.-]+)$/u.exec(
      file,
    );
    if (!parts || (await realpath(file)) !== file || !relative(project, file).startsWith("../"))
      refused();
    const meta = await stat(file);
    if (
      !meta.isFile() ||
      meta.size > 96 * 1024 * 1024 ||
      meta.mode & 0o022 ||
      (meta.uid !== 0 && meta.uid !== process.getuid?.())
    )
      refused();
    const source = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const digest = createHash("sha256");
    try {
      for await (const chunk of source.createReadStream({ autoClose: false })) digest.update(chunk);
    } finally {
      await source.close();
    }
    hash.update(file + "\0").update(digest.digest());
    if (file === binary) continue;
    const opt = `/opt/homebrew/opt/${parts[1]}`;
    if ((await realpath(opt)) !== dirname(dirname(file))) refused();
    aliases.add(opt);
    let name = parts[3]!;
    while (true) {
      for (const path of [join(opt, "lib", name), join(dirname(file), name)]) {
        if ((await realpath(path).catch(() => null)) === file) aliases.add(path);
      }
      const next = name.replace(/\.\d+\.dylib$/u, ".dylib");
      if (next === name) break;
      name = next;
    }
  }
  if (hash.digest("hex") !== nodeDigest) refused();
  return `(allow file-read* file-map-executable ${literals(files)})\n(allow file-read-metadata file-read-data ${literals(aliases)})`;
}

export function privatePiArgs(
  binary: string,
  libs: string,
  dirs: { readonly root: string; readonly state: string },
  port: string | undefined,
  script: string,
) {
  const profile = `${privateProfile(port, true)}\n${libs}\n(allow file-read* (subpath (param "SDK")))`;
  return [
    "-D",
    `BIN=${binary}`,
    "-D",
    `STATE=${dirs.state}`,
    "-D",
    `SDK=${dirs.root}`,
    "-p",
    profile,
    binary,
    "--no-addons",
    "--max-old-space-size=256",
    script,
  ];
}

export function privatePiEnv(root: string, state: string) {
  return {
    HOME: state,
    TMPDIR: state,
    PATH: "/usr/bin:/bin",
    LANG: "C",
    OPENSSL_CONF: join(state, "openssl.cnf"),
    PI_PACKAGE_DIR: root,
    PI_CODING_AGENT_DIR: state,
    PI_OFFLINE: "1",
    DO_NOT_TRACK: "1",
  };
}

export async function resolvePrivatePiNode(project: string, endpoint: string) {
  const port = privatePiPort(project, endpoint);
  if (process.version !== "v25.2.1") refused();
  const cwd = await realpath(project);
  const binary = nativeExecutable(process.execPath, cwd);
  if (!binary || !/^\.\.(?:\/|$)/u.test(relative(cwd, "/private/tmp"))) refused();
  return { binary, port, libs: await pinnedNodeProfile(binary, cwd) };
}

export async function spawnPrivatePi(
  project: string,
  endpoint: string,
  signal: AbortSignal,
  qualify = false,
) {
  if (process.platform === "linux") return spawnLinuxPrivatePi(project, endpoint, signal, qualify);
  const { binary, port, libs } = await resolvePrivatePiNode(project, endpoint);
  signal.throwIfAborted();
  const root = await mkdtemp("/private/tmp/bb-pi-");
  const state = join(root, "state");
  const remove = () => rm(root, { recursive: true, force: true, maxRetries: 3 });
  try {
    await mkdir(state, { mode: 0o700 });
    await stageSdk(root);
    const env = privatePiEnv(root, state);
    await writeFile(env.OPENSSL_CONF, "", { mode: 0o600 });
    signal.throwIfAborted();
    const args = privatePiArgs(
      binary,
      libs,
      { root, state },
      qualify ? undefined : port,
      join(root, "entry.mjs"),
    );
    const child = spawn(sandbox, args, { cwd: state, stdio: "pipe", env });
    const kill = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    };
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    child.once("error", kill);
    child.stdin.on("error", kill);
    child.stderr.resume();
    signal.addEventListener("abort", kill, { once: true });
    return {
      child,
      async close() {
        signal.removeEventListener("abort", kill);
        kill();
        await closed;
        await remove();
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}
