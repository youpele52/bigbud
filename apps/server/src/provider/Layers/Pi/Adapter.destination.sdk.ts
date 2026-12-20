import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostIsolationSupported } from "../../../workspace-access/WorkspaceRouteSupport.ts";
import { piEntry } from "./Adapter.destination.entry.ts";

// Installed 1.10.0 SDK index and bundled chunks only. Never load the package in
// the server or expose its installation tree to the child. New bytes need qualification.
const sdkDigest = "c5c21b96b457a0ede81b82b29657ae435c2ecf6ec0499833158b157f6fc08582";

export function refused(): never {
  throw new Error("Unqualified private Pi installation.");
}

/** Stages the digest-pinned SDK, its package manifest and the fixed entry into `root`. */
export async function stageSdk(root: string) {
  const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent/rpc-entry"));
  const dir = dirname(await realpath(entry));
  const chunks = join(dir, "chunks");
  if ((await realpath(chunks)) !== chunks) refused();
  const files = await readdir(chunks);
  if (files.length > 128 || files.some((name) => !/^[\w-]+\.js$/u.test(name))) refused();
  await mkdir(join(root, "chunks"), { mode: 0o700 });
  const hash = createHash("sha256");
  let remaining = 12 * 1024 * 1024;
  for (const name of ["index.js", ...files.toSorted().map((file) => `chunks/${file}`)]) {
    const source = await open(
      join(dir, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const metadata = await source.stat();
      if (!metadata.isFile() || metadata.size > remaining) refused();
      remaining -= metadata.size;
      const bytes = Buffer.alloc(metadata.size);
      if ((await source.read(bytes)).bytesRead !== bytes.length) refused();
      hash.update(name + "\0").update(createHash("sha256").update(bytes).digest());
      await writeFile(join(root, name), bytes, { flag: "wx", mode: 0o400 });
    } finally {
      await source.close();
    }
  }
  if (hash.digest("hex") !== sdkDigest) refused();
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "@earendil-works/pi-coding-agent", type: "module", version: "1.10.0" }),
    { flag: "wx", mode: 0o400 },
  );
  await writeFile(join(root, "entry.mjs"), piEntry, { flag: "wx", mode: 0o400 });
}

/** The loopback model port of an exact `http://127.0.0.1:<port>` endpoint, or a refusal. */
export function privatePiPort(project: string, endpoint: string) {
  const { port } = new URL(endpoint);
  if (
    !hostIsolationSupported("pi") ||
    !port ||
    endpoint !== `http://127.0.0.1:${port}` ||
    !isAbsolute(project)
  )
    refused();
  return port;
}
