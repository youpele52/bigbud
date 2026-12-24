import { constants, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

import { RemoteBackendAuthorityError } from "./authority.record.ts";
import { assertPrivateOwnership, type PrivatePathKind } from "./privatePermission.ts";

const MAX_IDENTITY_BYTES = 16 * 1024;
export const AUTHORITY_FILENAME = "remote-authority.json";

type IdentityFile = typeof AUTHORITY_FILENAME | "desktop-mobile.pin" | "desktop-mobile.json";

const UNSAFE_STATE =
  "Remote backend state must use owned private directories and an unlinked private identity file.";

function unsafeState(): never {
  throw new RemoteBackendAuthorityError("unsafe-state", UNSAFE_STATE);
}

/** The refusal keeps its message; its cause names the path and the mode to fix. */
function assertOwnedMode(stat: BigIntStats, mode: number, path: string, kind: PrivatePathKind) {
  try {
    assertPrivateOwnership(stat, {
      kind,
      path,
      allowedModes: [mode],
      message: UNSAFE_STATE,
      role: kind === "directory" ? "backend state directory" : "backend identity file",
    });
  } catch (cause) {
    throw new RemoteBackendAuthorityError("unsafe-state", UNSAFE_STATE, { cause });
  }
}

/** Called before the backend lock or any other state-root writer starts. */
export async function ensurePrivateRemoteStateRoot(stateDir: string) {
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(stateDir, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) unsafeState();
  assertOwnedMode(stat, 0o700, stateDir, "directory");
  return stat;
}

export async function readPrivateAuthority(
  stateDir: string,
  filename: IdentityFile = AUTHORITY_FILENAME,
): Promise<string | undefined> {
  const path = join(stateDir, filename);
  const handle = await fs
    .open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((cause) => {
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
      throw new RemoteBackendAuthorityError(
        "unsafe-state",
        "The private backend identity cannot be opened safely.",
        { cause },
      );
    });
  if (!handle) return undefined;
  try {
    const before = await handle.stat({ bigint: true });
    if (before.nlink !== 1n) {
      throw new RemoteBackendAuthorityError(
        "unsafe-state",
        "The remote identity has an unexpected link count. Preserve the identity and linked files, then repair the installation explicitly.",
      );
    }
    if (!before.isFile() || before.size > BigInt(MAX_IDENTITY_BYTES)) unsafeState();
    assertOwnedMode(before, 0o600, path, "file");
    const bytes = Buffer.alloc(MAX_IDENTITY_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const after = await handle.stat({ bigint: true });
    if (
      bytesRead > MAX_IDENTITY_BYTES ||
      BigInt(bytesRead) !== after.size ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ino !== after.ino ||
      after.nlink !== 1n
    )
      unsafeState();
    assertOwnedMode(after, 0o600, path, "file");
    return bytes.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Publish complete durable bytes without replacing an existing identity.
 * A crash between link/unlink preserves two private links and fails closed on restart;
 * identity is never returned or served until unlink and the directory sync finish.
 * Repair must preserve that key rather than silently prune unproven links or regenerate it.
 */
export async function publishPrivateAuthority(
  stateDir: string,
  contents: string,
  assertHeld: () => Promise<void>,
  filename: IdentityFile = AUTHORITY_FILENAME,
) {
  const temporary = join(stateDir, `.remote-authority-${randomBytes(16).toString("hex")}.tmp`);
  const finalPath = join(stateDir, filename);
  let temporaryExists = false;
  try {
    const handle = await fs.open(temporary, "wx", 0o600);
    temporaryExists = true;
    try {
      await handle.writeFile(contents, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await assertHeld();
    await fs.link(temporary, finalPath);
    await fs.unlink(temporary);
    temporaryExists = false;
    const directory = await fs.open(
      stateDir,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    if (temporaryExists) await fs.unlink(temporary);
  }
}
