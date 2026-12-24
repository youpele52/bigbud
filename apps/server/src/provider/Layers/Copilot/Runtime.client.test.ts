import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import Path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";
import { createLeasedCopilotClient } from "./Runtime.client.ts";
import { copilotCompatibility, resetCopilotCompatibility } from "./Runtime.compatibility.ts";
import { activeCopilotLeases, withCopilotRuntimeLock } from "@bigbud/shared/copilotRuntime.storage";

const control = vi.hoisted(() => ({
  errors: [] as Error[],
  constructError: false,
  startError: undefined as Error | undefined,
  starts: 0,
}));
vi.mock("./copilotSdk.lazy.ts", async () => {
  const sdk = await import("@microsoft/copilot-sdk");
  const fake = {
    ...sdk,
    CopilotClient: class {
      constructor() {
        if (control.constructError) throw new Error("constructor failed");
      }
      async start() {
        control.starts++;
        if (control.startError) throw control.startError;
      }
      // Mirrors SDK 2.0.16 client.js: createSession/resumeSession auto-start via `this.start()`.
      async createSession() {
        await this.start();
        return {};
      }
      async stop() {
        return control.errors;
      }
      async forceStop() {}
    },
  };
  return { copilotSdk: () => fake, loadCopilotSdk: async () => fake };
});
const roots: string[] = [];
afterEach(async () => {
  control.errors = [];
  control.constructError = false;
  control.startError = undefined;
  control.starts = 0;
  resetCopilotCompatibility();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function storage() {
  const root = await mkdtemp(Path.join(tmpdir(), "copilot-client-"));
  roots.push(root);
  return root;
}
const leases = (root: string) => withCopilotRuntimeLock(root, () => activeCopilotLeases(root));

describe("Copilot client runtime leases", () => {
  it("holds its lease until successful stop and releases idempotently", async () => {
    const root = await storage();
    const client = await createLeasedCopilotClient(
      { binaryPath: "/configured/copilot" },
      undefined,
      root,
    );
    expect(await leases(root)).toBe(1);
    await client.stop();
    await client.stop();
    expect(await leases(root)).toBe(0);
  });
  it("retains ownership on uncertain stop until force-stop succeeds", async () => {
    const root = await storage();
    const client = await createLeasedCopilotClient(
      { binaryPath: "/configured/copilot" },
      undefined,
      root,
    );
    control.errors = [new Error("stop failed")];
    await client.stop();
    expect(await leases(root)).toBe(1);
    await client.forceStop();
    expect(await leases(root)).toBe(0);
  });
  it("releases a lease if client construction fails before starting a process", async () => {
    const root = await storage();
    control.constructError = true;
    await expect(
      createLeasedCopilotClient({ binaryPath: "/configured/copilot" }, undefined, root),
    ).rejects.toThrow("constructor failed");
    expect(await leases(root)).toBe(0);
  });
});

describe("Copilot client start classification", () => {
  async function configured(root: string) {
    const path = Path.join(root, "copilot");
    await writeFile(path, "#!/bin/sh\n", { mode: 0o755 });
    // Native executables keep their argv[0] path; only npm JS loaders are realpath-resolved.
    return path;
  }
  const MISMATCH =
    "SDK protocol version mismatch: SDK supports versions 3-3, but server reports 4.";

  it("records a started runtime as compatible and keeps the lease until stop", async () => {
    const root = await storage();
    const runtime = await configured(root);
    const client = await createLeasedCopilotClient({ binaryPath: runtime }, undefined, root);
    await client.start();
    expect(control.starts).toBe(1);
    expect(copilotCompatibility(runtime)).toBe("compatible");
    expect(await leases(root)).toBe(1);
    await client.stop();
    expect(await leases(root)).toBe(0);
  });

  it("maps a protocol mismatch to the shared message and records the path", async () => {
    const root = await storage();
    const runtime = await configured(root);
    const client = await createLeasedCopilotClient({ binaryPath: runtime }, undefined, root);
    const raw = new Error(MISMATCH);
    control.startError = raw;
    await expect(client.start()).rejects.toMatchObject({
      message: INCOMPATIBLE_COPILOT_MESSAGE,
      cause: raw,
    });
    expect(copilotCompatibility(runtime)).toBe("incompatible");
    expect(await leases(root)).toBe(1);
    await client.forceStop();
    expect(await leases(root)).toBe(0);
  });

  it("classifies the implicit start from createSession through the instance start", async () => {
    const root = await storage();
    const runtime = await configured(root);
    const client = await createLeasedCopilotClient({ binaryPath: runtime }, undefined, root);
    control.startError = new Error(MISMATCH);
    await expect(
      client.createSession({ onPermissionRequest: () => ({ kind: "reject" }) } as never),
    ).rejects.toThrow(INCOMPATIBLE_COPILOT_MESSAGE);
    expect(control.starts).toBe(1);
    expect(copilotCompatibility(runtime)).toBe("incompatible");
    await client.forceStop();
    expect(await leases(root)).toBe(0);
  });

  it("rethrows other start errors unchanged", async () => {
    const root = await storage();
    const runtime = await configured(root);
    const client = await createLeasedCopilotClient({ binaryPath: runtime }, undefined, root);
    const raw = new Error("spawn EACCES");
    control.startError = raw;
    await expect(client.start()).rejects.toBe(raw);
    expect(copilotCompatibility(runtime)).toBe("unknown");
    await client.forceStop();
  });

  it("leaves injected test clients unwrapped", async () => {
    const root = await storage();
    const start = vi.fn(async () => {
      throw new Error(MISMATCH);
    });
    const client = await createLeasedCopilotClient(
      { binaryPath: "/configured/copilot" },
      () => ({ start }) as never,
      root,
    );
    await expect(client.start()).rejects.toThrow(MISMATCH);
    expect(await leases(root)).toBe(0);
  });
});
