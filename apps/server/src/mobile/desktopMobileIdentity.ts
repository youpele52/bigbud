import { createHash } from "node:crypto";
import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { createAuthorityRecord } from "../remote-backend/authority.ts";
import {
  ensurePrivateRemoteStateRoot,
  publishPrivateAuthority,
  readPrivateAuthority,
} from "../remote-backend/authority.files.ts";
import {
  decodeAuthorityRecord,
  installationFingerprint,
} from "../remote-backend/authority.record.ts";
import type { BackendInstanceShape } from "../startup/backendInstance.ts";

type Owner = Pick<BackendInstanceShape, "assertHeld" | "machineId" | "stateDir">;
const digest = (raw: string) => createHash("sha256").update(raw).digest("hex");
const invalid = () => new Error("Desktop mobile identity unavailable");

async function absent(path: string) {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return true;
    throw invalid();
  }
}

async function readIdentity(owner: Owner, expected?: string) {
  await owner.assertHeld();
  const root = await lstat(owner.stateDir, { bigint: true });
  const dir = join(owner.stateDir, "desktop-mobile-identity");
  if (!root.isDirectory()) throw invalid();
  if (
    !owner.machineId ||
    !process.getuid ||
    root.uid !== BigInt(process.getuid()) ||
    (root.mode & 0o022n) !== 0n
  ) {
    // Legacy web only, never native admission. A pin, interrupted setup, or
    // uncertain file status must never be treated as an uninitialized desktop.
    if (
      expected !== undefined ||
      !(await absent(dir)) ||
      !(await absent(join(owner.stateDir, "desktop-mobile.pin")))
    )
      throw invalid();
    await owner.assertHeld();
    return null;
  }
  let pin = await readPrivateAuthority(owner.stateDir, "desktop-mobile.pin");
  if (pin === undefined && expected === undefined) {
    // Exclusive creation distinguishes first use from a missing pin or interrupted publication.
    await owner.assertHeld();
    await mkdir(dir, { mode: 0o700 });
    await ensurePrivateRemoteStateRoot(dir);
    const record = await createAuthorityRecord(owner.machineId, root);
    const raw = `${JSON.stringify(record)}\n`;
    await publishPrivateAuthority(dir, raw, owner.assertHeld, "desktop-mobile.json");
    pin = digest(raw);
    await publishPrivateAuthority(owner.stateDir, pin, owner.assertHeld, "desktop-mobile.pin");
  }
  if (pin === undefined || (expected !== undefined && expected !== pin)) throw invalid();
  if (!(await lstat(dir)).isDirectory()) throw invalid();
  await ensurePrivateRemoteStateRoot(dir);
  const raw = await readPrivateAuthority(dir, "desktop-mobile.json");
  if (!raw || digest(raw) !== pin) throw invalid();
  const { record } = decodeAuthorityRecord(raw);
  const { authority, installationFingerprint: fingerprint } = record;
  if (
    authority.keyEpoch !== 1 ||
    fingerprint !== installationFingerprint(authority.authorityId, owner.machineId, root)
  )
    throw invalid();
  await owner.assertHeld();
  return { pin, identity: { authority, installationFingerprint: fingerprint } };
}

/** One owner per router. Coalesce concurrent reads, but never serve a cached identity on I/O failure. */
export function desktopMobileIdentity(owner: Owner) {
  let expected: string | undefined;
  let pending: ReturnType<typeof readIdentity> | undefined;
  return async () => {
    pending ??= readIdentity(owner, expected)
      .then((result) => {
        if (result) expected = result.pin;
        return result;
      })
      .finally(() => {
        pending = undefined;
      });
    return (await pending)?.identity ?? null;
  };
}
