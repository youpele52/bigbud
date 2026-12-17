import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Provider } from "./qualification.fixtures.ts";

const registry = "https://registry.npmjs.org/";
const maxBytes = 8 * 1024 * 1024;
export async function download(url: string, limit: number, timeout = 30000) {
  const response = await fetch(url, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok || !response.body) throw new Error("Registry download failed");
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > limit) throw new Error("Registry payload exceeds the qualification limit");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
export function verifyArchiveIdentity(name: string, version: string, metadata: unknown) {
  const data = metadata as {
    name?: unknown;
    version?: unknown;
    dist?: { integrity?: unknown; tarball?: unknown };
  };
  const url = `${registry}${name}/-/${name.split("/")[1]}-${version}.tgz`;
  const integrity = data?.dist?.integrity;
  if (data?.name !== name || data.version !== version || data.dist?.tarball !== url)
    throw new Error("Registry identity or tarball mismatch");
  if (typeof integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/.test(integrity))
    throw new Error("Registry SHA-512 missing or malformed");
  return { url, integrity };
}
export function verifyPackageMetadata(provider: Provider, version: string, metadata: unknown) {
  const { url, integrity } = verifyArchiveIdentity(provider.package, version, metadata);
  const bin = (metadata as { bin?: Record<string, unknown> }).bin?.[provider.bin];
  if (typeof bin !== "string" || !/^bin\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(bin))
    throw new Error("Unexpected registry launcher layout");
  return { url, bin, integrity };
}
export async function registryArchive(provider: Provider, version: string) {
  const data: unknown = JSON.parse(
    (
      await download(`${registry}${provider.package.replace("/", "%2f")}/${version}`, 256 * 1024)
    ).toString("utf8"),
  );
  const { url, bin, integrity } = verifyPackageMetadata(provider, version, data);
  const archive = await download(url, maxBytes);
  if (`sha512-${createHash("sha512").update(archive).digest("base64")}` !== integrity)
    throw new Error("Registry archive integrity mismatch");
  const read = (name: string) =>
    execFileSync("/usr/bin/tar", ["-xOzf", "-", `package/${name}`], {
      input: archive,
      maxBuffer: maxBytes,
      timeout: 10000,
      env: { LC_ALL: "C" },
      stdio: ["pipe", "pipe", "ignore"],
    });
  return { bin, integrity, manifest: read("package.json"), launcher: read(bin) };
}

// A witnessed CI transaction is not proof of how an arbitrary existing installation was acquired.
export async function verifyInstalledBytes(
  prefix: string,
  provider: Provider,
  archive: Awaited<ReturnType<typeof registryArchive>>,
) {
  const root = join(prefix, "lib/node_modules", provider.package);
  for (const [name, bytes] of [
    ["package.json", archive.manifest],
    [archive.bin, archive.launcher],
  ] as const) {
    const path = join(root, name);
    const info = await lstat(path);
    if (
      !bytes.length ||
      !info.isFile() ||
      info.size !== bytes.length ||
      (await realpath(path)) !== path ||
      !(await readFile(path)).equals(bytes)
    )
      throw new Error(
        name === "package.json"
          ? "Installed manifest differs from verified archive"
          : "Installed launcher differs from verified archive",
      );
  }
  if ((await realpath(join(prefix, "bin", provider.bin))) !== join(root, archive.bin))
    throw new Error("Global launcher points outside the verified package");
}
