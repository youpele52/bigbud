import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath, link, rename, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { download, verifyArchiveIdentity, type registryArchive } from "./qualification.registry.ts";

const nativeName = "@anthropic-ai/claude-code-darwin-arm64";
const limit = 384 * 1024 * 1024;
async function binaryDigest(stream: NodeJS.ReadableStream) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error("Native launcher exceeds qualification limit");
    hash.update(chunk);
  }
  if (!size) throw new Error("Empty native launcher");
  return hash.digest("hex");
}

async function archiveDigest(bytes: Buffer) {
  const tar = spawn("/usr/bin/tar", ["-xOzf", "-", "package/claude"], {
    env: { LC_ALL: "C" },
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 60000,
  });
  const done = new Promise<void>((resolve, reject) => {
    tar.once("error", reject);
    tar.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error("Native launcher archive read failed")),
    );
  });
  try {
    const [digest] = await Promise.all([
      binaryDigest(tar.stdout),
      pipeline([bytes], tar.stdin),
      done,
    ]);
    return digest;
  } catch (error) {
    if (tar.exitCode === null && tar.signalCode === null) tar.kill();
    throw error;
  }
}

// The scripts-disabled wrapper ships a stub. Reproduce only the verified hardlink in the disposable prefix.
export async function stageClaudeNative(
  prefix: string,
  version: string,
  archive: Awaited<ReturnType<typeof registryArchive>>,
) {
  const wrapper = JSON.parse(archive.manifest.toString("utf8"));
  if (
    archive.bin !== "bin/claude.exe" ||
    wrapper.name !== "@anthropic-ai/claude-code" ||
    wrapper.version !== version ||
    wrapper.optionalDependencies?.[nativeName] !== version
  )
    throw new Error("Unexpected Claude native dependency binding");
  const root = join(prefix, "lib/node_modules/@anthropic-ai/claude-code");
  const launcher = join(root, archive.bin);
  const source = join(root, "node_modules", nativeName, "claude");
  const stat = await lstat(source);
  if (
    !stat.isFile() ||
    !(stat.mode & 0o111) ||
    stat.size > limit ||
    (await realpath(source)) !== source
  )
    throw new Error("Invalid installed native launcher");
  const metadata = JSON.parse(
    (
      await download(
        `https://registry.npmjs.org/${nativeName.replace("/", "%2f")}/${version}`,
        256 * 1024,
      )
    ).toString("utf8"),
  );
  const { url, integrity } = verifyArchiveIdentity(nativeName, version, metadata);
  const bytes = await download(url, 192 * 1024 * 1024, 180000);
  if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== integrity)
    throw new Error("Native archive integrity mismatch");
  const digest = await archiveDigest(bytes);
  if ((await binaryDigest(createReadStream(source))) !== digest)
    throw new Error("Native launcher differs from verified archive");
  if (
    (await realpath(launcher)) !== launcher ||
    !(await readFile(launcher)).equals(archive.launcher)
  )
    throw new Error("Wrapper changed during verification");
  const staged = join(root, "bin/.verified-claude");
  await link(source, staged);
  await rename(staged, launcher);
  if (
    (await realpath(join(prefix, "bin/claude"))) !== launcher ||
    (await binaryDigest(createReadStream(launcher))) !== digest
  )
    throw new Error("Native launcher changed during staging");
  return {
    mode: "verified-native-hardlink",
    package: nativeName,
    version,
    integrity,
    digest,
    lifecycleScripts: false,
  };
}
