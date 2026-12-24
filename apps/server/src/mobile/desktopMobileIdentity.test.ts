import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeBackendInstance } from "../startup/backendInstance.ts";
import { acquireStateDirLock } from "../startup/stateDirLock.ts";
import { desktopMobileIdentity } from "./desktopMobileIdentity.ts";

let base: string;
const open = async (profile = "first") => {
  const stateDir = join(base, profile);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const handle = await acquireStateDirLock({ stateDir, port: 0 });
  const owner = makeBackendInstance(handle, stateDir);
  return {
    owner,
    read: desktopMobileIdentity(owner),
    release: handle.release,
    key: join(stateDir, "desktop-mobile-identity", "desktop-mobile.json"),
    pin: join(stateDir, "desktop-mobile.pin"),
  };
};

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "desktop-mobile-"));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe.runIf(process.getuid !== undefined)("desktop mobile identity", () => {
  it("coalesces concurrent initial reads, survives lock turnover and separates profiles", async () => {
    const first = await open();
    const [a, b] = await Promise.all([first.read(), first.read()]);
    expect(a).toEqual(b);
    expect(Object.keys(a ?? {}).toSorted()).toEqual(["authority", "installationFingerprint"]);
    await first.release();
    const next = await open();
    await expect(first.read()).rejects.toThrow();
    expect(await next.read()).toEqual(a);
    const second = await open("second");
    expect((await second.read())?.authority.authorityId).not.toEqual(a?.authority.authorityId);
    await next.release();
    await second.release();
  });

  it("never downgrades an initialized profile when the state root becomes group writable", async () => {
    const first = await open();
    const identity = await first.read();
    expect(identity).not.toBeNull();
    await chmod(first.owner.stateDir, 0o775);
    await expect(first.read()).rejects.toThrow();
    await first.release();
    const next = await open();
    await expect(next.read()).rejects.toThrow();
    await chmod(next.owner.stateDir, 0o755);
    expect(await next.read()).toEqual(identity);
    await next.release();
  });

  it.each(["pin", "key"] as const)("never recreates a missing %s", async (file) => {
    const first = await open();
    await first.read();
    await unlink(first[file]);
    await expect(first.read()).rejects.toThrow();
    await first.release();
    const next = await open();
    await expect(next.read()).rejects.toThrow();
    await expect(readFile(next[file])).rejects.toMatchObject({ code: "ENOENT" });
    await next.release();
  });

  it("rejects unsafe permissions, malformed records and replacement even after restart", async () => {
    const first = await open();
    await first.read();
    await chmod(first.key, 0o644);
    await expect(first.read()).rejects.toThrow();
    await chmod(first.key, 0o600);
    await writeFile(first.key, "{}");
    await expect(first.read()).rejects.toThrow();
    const other = await open("other");
    await other.read();
    await copyFile(other.key, first.key);
    await expect(first.read()).rejects.toThrow();
    await copyFile(other.pin, first.pin);
    await expect(first.read()).rejects.toThrow();
    await first.release();
    await other.release();
    const next = await open();
    await expect(next.read()).rejects.toThrow();
    await next.release();
  });

  it("rejects copied roots and changed machine identities", async () => {
    const first = await open();
    await first.read();
    await expect(desktopMobileIdentity({ ...first.owner, machineId: "other" })()).rejects.toThrow();
    await first.release();
    await cp(first.owner.stateDir, join(base, "copy"), { recursive: true });
    const copy = await open("copy");
    await expect(copy.read()).rejects.toThrow();
    await copy.release();
  });
});
