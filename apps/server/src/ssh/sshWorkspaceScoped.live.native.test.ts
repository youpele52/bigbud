import { randomUUID, randomBytes, createHash } from "node:crypto";
import { writeFile, readFile, stat } from "node:fs/promises";
import { machineIdentity } from "@bigbud/shared/machineIdentity";
import { publishApprovedWorkspaceFile } from "../workspace-access/WorkspaceOwner.create.ts";
import {
  supportsWorkspacePublication,
  queryWorkspacePublication,
} from "../workspace-access/WorkspaceOwner.receipt.ts";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import { workspaceRemoteMetadata } from "../workspace-access/WorkspaceRemoteMetadata.ts";
import { executeAuthenticatedWorkspaceRead } from "../workspace-access/WorkspaceOwner.agent.ts";
import {
  linuxBridge,
  openNativeScoped,
  pinnedLoopback,
  qualify,
} from "./sshWorkspaceScoped.live.fixture.ts";

// Layer 1: genuine production SSH owner and private OpenSSH server on macOS.
it.runIf(qualify)(
  "authenticates using the pre-pinned key and reads a disposable marker through the production SSH owner",
  async () => {
    const server = await pinnedLoopback();
    const marker = randomUUID();
    await writeFile(join(server.dir, "marker"), marker, { mode: 0o600 });
    await withProductionV2Owner(server.target, 1, async ({ handle, targets }) => {
      const { descriptor } = targets[0]!;
      const bound = handle.target(descriptor, { signal: undefined });
      const trust = await bound.inspectTrust();
      expect(trust.state).toBe("verified");
      expect(trust.fingerprint === server.fingerprint).toBe(true);
      expect(handle.capabilities?.has("workspace.scopedLease")).toBe(true);
      const read = await bound.readSshOwnerWorkspaceFile({
        executionTargetId: bound.targetId,
        workspaceRoot: server.dir,
        relativePath: "marker",
        kind: "preview",
      });
      expect(Buffer.from(read.data).toString() === marker).toBe(true);
      expect(await server.authenticated()).toBe(true);
    });
  },
  60000,
);

// Layer 2: fixed test command on the private SSH server, not a Linux production launch recipe.
it.runIf(qualify && process.arch === "arm64")(
  "reads and publishes an exact file on native arm64 macOS via authenticated scoped-only SSH",
  async () => {
    const server = await pinnedLoopback();
    const sample = randomBytes(24);
    await writeFile(join(server.workspace, "original"), sample, { mode: 0o600 });
    const { connection, agentEpoch, lease, owner, signal } = await openNativeScoped(server);
    try {
      expect(owner.platform).toBe("darwin");
      expect(owner.hostIdentity === machineIdentity()).toBe(true);
      expect(owner.accountIdentity === `uid:${process.geteuid?.()}`).toBe(true);
      expect(connection.supportsCapability("workspace.files")).toBe(false);
      expect(connection.supportsCapability("process.run")).toBe(false);
      expect(supportsWorkspacePublication(connection)).toBe(true);
      expect((await stat(server.publicationDir)).mode & 0o777).toBe(0o700);
      const inspect = (name: string) =>
        Effect.runPromise(
          workspaceRemoteMetadata.inspect(lease, {
            owner,
            scope: "file",
            path: join(server.workspace, name),
          }),
        );
      const file = await inspect("original");
      if (!file.leafIdentity) throw new Error("missing fixture leaf");
      const binding = {
        backend: "remote-agent" as const,
        hostId: owner.hostIdentity,
        accountId: owner.accountIdentity,
        generation: owner.bindingRevision,
        canonicalRoot: file.canonicalRoot,
        rootIdentity: file.rootIdentity,
        relativePath: "original",
        revision: owner.bindingRevision,
        taskRevision: 1,
        leaseId: randomUUID(),
      };
      const read = (leafIdentity: string) =>
        executeAuthenticatedWorkspaceRead(
          binding,
          { kind: "read", maxBytes: 128 },
          async () =>
            lease.current() && (await server.authenticated())
              ? { binding, connection, agentEpoch, leafIdentity }
              : undefined,
          signal,
        );
      expect((await read("stale")).kind).toBe("denied");
      const result = await read(file.leafIdentity);
      if (result.kind !== "read") throw new Error("native scoped read refused");
      expect(Buffer.from(result.bytes).equals(sample)).toBe(true);
      const absent = await inspect("created");
      expect(absent.leafIdentity).toBeNull();
      expect(absent.rootIdentity).toBe(binding.rootIdentity);
      const publicationId = randomBytes(32).toString("hex");
      const create = { ...binding, relativePath: "created", publicationId };
      const auth = { binding: create, connection, agentEpoch, leafIdentity: null };
      const content = randomBytes(43);
      const version = createHash("sha256").update(content).digest("hex");
      const written = await publishApprovedWorkspaceFile(
        create,
        content,
        async () => (lease.current() && (await server.authenticated()) ? auth : undefined),
        signal,
      );
      expect(written.kind).toBe("written");
      expect(
        await queryWorkspacePublication(auth, publicationId, version, content.length, signal),
      ).toBe("confirmed");
      expect((await readFile(join(server.workspace, "created"))).equals(content)).toBe(true);
      expect((await readFile(join(server.workspace, "original"))).equals(sample)).toBe(true);
    } finally {
      await connection.closeConfirmed(5000);
    }
  },
  30000,
);

// Layer 3: genuine SSH and genuine scoped protocol, but a fixed test bridge in
// place of the production Linux registry/launch recipe. Never a qualification of that recipe.
it.runIf(qualify && !!process.env.BIGBUD_TEST_SCOPED_LINUX_IMAGES)(
  "uses the pinned loopback SSH bridge to a real, networkless Linux scoped-only child",
  async () => {
    const server = await pinnedLoopback();
    const sha256 = process.env.BIGBUD_TEST_SCOPED_LINUX_SHA256;
    if (!sha256 || !/^[0-9a-f]{64}$/u.test(sha256))
      throw new Error("local Linux fixture binary hash required");
    const runtime = {
      origin: "managed" as const,
      generation: "fixture",
      version: "0.1.0",
      buildDigest: "0.1.0",
      targetTriple: "aarch64-unknown-linux-musl",
      sha256,
      binaryPath: `/fixture/.bigbud/agent/bin/0.1.0/${sha256}/bigbud-remote-agent`,
      statePath: "/fixture/.bigbud/agent/runtimes/fixture",
      socketPath: "/fixture/.bigbud/agent/runtimes/fixture/supervisor.sock",
      logPath: "/fixture/.bigbud/agent/runtimes/fixture/supervisor.log",
    };
    const executionTargetId = `ssh:host=127.0.0.1&port=${server.target.port}&transport=agent`;
    const connection = await RemoteAgentConnection.ssh({
      executionTargetId,
      runtime,
      owner: linuxBridge(server),
      timeoutMs: 5000,
    });
    const lost = new AbortController();
    const unsubscribe = connection.onFailure(() => lost.abort());
    const current = () =>
      !lost.signal.aborted && connection.supportsCapability("workspace.scoped-only");
    try {
      const { agentEpoch } = await connection.handshake();
      expect(await server.authenticated()).toBe(true);
      expect(connection.supportsCapability("workspace.scoped-only")).toBe(true);
      expect(connection.supportsCapability("workspace.files")).toBe(false);
      const lease = {
        connection,
        agentEpoch,
        connectionId: "fixture",
        current,
        check: () => (current() ? Effect.succeed(undefined) : Effect.fail("untrusted" as const)),
      };
      const identity = await Effect.runPromise(workspaceRemoteMetadata.identity(lease));
      expect(identity).toMatchObject({ platform: "linux", accountIdentity: "uid:65534" });
      const owner = { ...identity, backendId: "fixture", executionTargetId, bindingRevision: 1 };
      const metadata = await Effect.runPromise(
        workspaceRemoteMetadata.inspect(lease, { owner, scope: "file", path: "/fixture/original" }),
      );
      expect(metadata.suffix).toEqual(["original"]);
      if (!metadata.leafIdentity) throw new Error("missing fixture leaf");
      const binding = {
        backend: "remote-agent" as const,
        hostId: owner.hostIdentity,
        accountId: owner.accountIdentity,
        generation: 1,
        canonicalRoot: metadata.canonicalRoot,
        rootIdentity: metadata.rootIdentity,
        relativePath: "original",
        revision: 1,
        taskRevision: 1,
        leaseId: randomUUID(),
      };
      const read = async (leafIdentity: string) =>
        executeAuthenticatedWorkspaceRead(
          binding,
          { kind: "read", maxBytes: 128 },
          async () =>
            current() && (await server.authenticated())
              ? { binding, connection, agentEpoch, leafIdentity }
              : undefined,
          lost.signal,
        );
      expect((await read("different")).kind).toBe("denied");
      const result = await read(metadata.leafIdentity);
      if (result.kind !== "read") throw new Error("scoped read refused");
      expect([...result.bytes]).toEqual([0, 255, 1, 2, 3]);
    } finally {
      lost.abort();
      unsubscribe();
      await connection.closeConfirmed(5000);
    }
  },
  30000,
);
