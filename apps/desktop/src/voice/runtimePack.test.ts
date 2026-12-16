import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceRuntimePack, type RuntimeDescriptor } from "./runtimePack";

const bytes = Buffer.from("inert test fixture; not executable");
const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const rootDirs: string[] = [];
async function directory() {
  const path = await mkdtemp(join(tmpdir(), "voice-runtime-test-"));
  rootDirs.push(path);
  return path;
}
function descriptor(overrides: Partial<RuntimeDescriptor> = {}): RuntimeDescriptor {
  const unsigned = {
    version: "2.0.4",
    protocol: 1,
    target: "darwin-arm64",
    bytes: bytes.length,
    digest: createHash("sha256").update(bytes).digest("hex"),
    url: "https://runtime.example.test/releases/voice",
    hosts: ["runtime.example.test"],
    executable: "bigbud-voice",
    models: ["a".repeat(64)],
    ...overrides,
  };
  return {
    ...unsigned,
    signature: sign(null, Buffer.from(JSON.stringify(unsigned)), keys.privateKey).toString(
      "base64",
    ),
  };
}
function pack(dir: string, desc: RuntimeDescriptor | null, extra: Record<string, unknown> = {}) {
  return new VoiceRuntimePack(dir, {
    descriptor: desc,
    publicKey,
    platform: "darwin",
    arch: "arm64",
    checkPlatformSignature: async () => true,
    ...extra,
  });
}
const response = () =>
  new Response(bytes, { status: 200, headers: { "content-length": String(bytes.length) } });

afterEach(async () => {
  await Promise.all(rootDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("VoiceRuntimePack", () => {
  it("has no production release until a signed descriptor is pinned", async () => {
    const runtime = new VoiceRuntimePack("/unused");
    expect(runtime.release).toBeNull();
    expect(await runtime.verifiedPath()).toBeNull();
  });

  it("rejects invalid keys, signatures, and target mismatches", async () => {
    const dir = await directory();
    const signed = descriptor();
    expect(pack(dir, signed, { publicKey: "not a public key" }).release).toBeNull();
    expect(
      pack(dir, { ...signed, signature: Buffer.from("bad").toString("base64") }).release,
    ).toBeNull();
    expect(pack(dir, descriptor({ target: "darwin-x64" })).release).toBeNull();
    expect(
      pack(dir, descriptor({ models: Array.from({ length: 33 }, () => "a".repeat(64)) })).release,
    ).toBeNull();
    expect(await pack(dir, signed, { platform: "win32" }).verifiedPath()).toBeNull();
  });

  it("pins host redirects and verifies downloaded size, hash, and platform signature", async () => {
    const dir = await directory();
    const desc = descriptor();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response());
    const runtime = pack(dir, desc, { fetch: fetcher });
    expect(runtime.release).toMatchObject({
      version: "2.0.4",
      bytes: bytes.length,
      models: ["a".repeat(64)],
    });
    const progress: number[] = [];
    await runtime.install(new AbortController().signal, (received) => progress.push(received));
    expect(progress.at(-1)).toBe(bytes.length);
    expect(await runtime.verifiedPath()).toBe(
      join(dir, "runtime-packs", desc.digest, desc.executable),
    );
    expect(fetcher).toHaveBeenCalledTimes(1);

    const badHost = pack(await directory(), desc, {
      fetch: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: "https://runtime.example.test.attacker.invalid/file" },
        }),
      ),
    });
    await expect(badHost.install(new AbortController().signal, () => {})).rejects.toThrow(
      "not pinned",
    );
  });

  it("fails closed on incorrect bytes and detects post-install tampering", async () => {
    const dir = await directory();
    const desc = descriptor();
    const bad = pack(dir, desc, {
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response("changed")),
    });
    await expect(bad.install(new AbortController().signal, () => {})).rejects.toThrow("integrity");
    expect(await bad.verifiedPath()).toBeNull();

    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response());
    const good = pack(dir, desc, { fetch: fetcher });
    await good.install(new AbortController().signal, () => {});
    await chmod(join(dir, "runtime-packs", desc.digest, desc.executable), 0o600);
    await writeFile(join(dir, "runtime-packs", desc.digest, desc.executable), "tampered");
    expect(await good.verifiedPath()).toBeNull();
    await good.install(new AbortController().signal, () => {});
    expect(await good.verifiedPath()).toBe(
      join(dir, "runtime-packs", desc.digest, desc.executable),
    );
    expect(await readFile(join(dir, "runtime-packs", desc.digest, desc.executable))).toEqual(bytes);
  });

  it("refuses to repair an installation directory containing an unexpected file", async () => {
    const dir = await directory();
    const desc = descriptor();
    const root = join(dir, "runtime-packs");
    const target = join(root, desc.digest);
    await mkdir(target, { recursive: true, mode: 0o700 });
    await writeFile(join(target, desc.executable), "wrong");
    await writeFile(join(target, "unexpected"), "preserve me");
    const runtime = pack(dir, desc, { fetch: vi.fn<typeof fetch>().mockResolvedValue(response()) });

    await expect(runtime.install(new AbortController().signal, () => {})).rejects.toThrow(
      "not safely repairable",
    );
    expect(await readFile(join(target, "unexpected"), "utf8")).toBe("preserve me");
    expect(await runtime.verifiedPath()).toBeNull();
  });

  it("does not follow a tampered executable symlink and repairs its own named path", async () => {
    const dir = await directory();
    const desc = descriptor();
    const root = join(dir, "runtime-packs");
    const target = join(root, desc.digest);
    const external = join(dir, "outside");
    await mkdir(target, { recursive: true, mode: 0o700 });
    await writeFile(external, "must remain untouched");
    await symlink(external, join(target, desc.executable));
    const runtime = pack(dir, desc, { fetch: vi.fn<typeof fetch>().mockResolvedValue(response()) });

    expect(await runtime.verifiedPath()).toBeNull();
    await runtime.install(new AbortController().signal, () => {});
    expect(await runtime.verifiedPath()).toBe(join(target, desc.executable));
    expect(await readFile(external, "utf8")).toBe("must remain untouched");
  });

  it("cancels without activation and removes only its verified named pack", async () => {
    const dir = await directory();
    const desc = descriptor();
    const controller = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      pull(streamController) {
        streamController.enqueue(bytes.subarray(0, 3));
        controller.abort();
      },
    });
    const cancelled = pack(dir, desc, {
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(stream)),
    });
    await expect(cancelled.install(controller.signal, () => {})).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(await cancelled.verifiedPath()).toBeNull();

    const runtimeRoot = join(dir, "runtime-packs");
    await mkdir(runtimeRoot, { mode: 0o700, recursive: true });
    await writeFile(
      join(runtimeRoot, ".install-lock"),
      "99999999:00000000-0000-0000-0000-000000000000",
    );
    const recovered = pack(dir, desc, {
      fetch: vi.fn<typeof fetch>().mockResolvedValue(response()),
    });
    await recovered.install(new AbortController().signal, () => {});
    expect(await recovered.verifiedPath()).toBe(join(runtimeRoot, desc.digest, desc.executable));

    const installed = recovered;
    const executable = join(runtimeRoot, desc.digest, desc.executable);
    expect(await readFile(executable)).toEqual(bytes);
    await installed.remove();
    expect(await installed.verifiedPath()).toBeNull();
  });
});
