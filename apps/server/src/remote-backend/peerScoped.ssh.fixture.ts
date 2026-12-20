import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PeerGrant } from "@bigbud/contracts/server/remotePeer.ts";
import type { PeerPairing } from "@bigbud/contracts/server/remotePeer.pairing.ts";
import { onTestFinished } from "vitest";
import { makeProductionPeerOwnerAdapters } from "../peer-orchestration/peerCoordinator.owner.production.ts";
import {
  makeSshPeerTransport,
  sshHostKeyFingerprint,
} from "../peer-orchestration/peerCoordinator.transport.ts";
import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { startPrivateSshd } from "../ssh/sshOwnerConnectionStates.live.fixture.ts";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { makeBackendInstance, type BackendInstanceShape } from "../startup/backendInstance.ts";
import { acquireStateDirLock } from "../startup/stateDirLock.ts";
import { loadRemoteBackendIdentity, type RemoteBackendIdentity } from "./authority.ts";
import { peerAuthorizedKeysLine } from "./peerAuthorizedKeys.ts";
import { sendPeerRequest } from "./peerRelay.request.ts";
import { makeOwnedPeerRelaySshChannels } from "./peerRelay.ssh.owner.ts";

interface Backends {
  coordinatorOwner: BackendInstanceShape;
  workerOwner: BackendInstanceShape;
  coordinator: RemoteBackendIdentity;
  worker: RemoteBackendIdentity;
  workspaceRoot: string;
}
interface Enrollment extends Backends {
  publicKey: string;
  coordinatorKeyFingerprint: string;
}
type Options = { issueGrant: (input: Enrollment) => Promise<PeerGrant> };

async function withIdentity(
  stateDir: string,
  port: number,
  run: (owner: BackendInstanceShape, renew: () => Promise<BackendInstanceShape>) => Promise<void>,
) {
  await mkdir(stateDir, { mode: 0o700 });
  let lock = await acquireStateDirLock({ stateDir, port });
  try {
    await run(makeBackendInstance(lock, stateDir), async () => {
      await lock.release();
      lock = await acquireStateDirLock({ stateDir, port });
      return makeBackendInstance(lock, stateDir);
    });
  } finally {
    await lock.release();
  }
}

const moduleUrl = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);

// The macOS fixture has no Linux service installation. Resolve only this worker's
// socket; the actual relay entry still parses the forced argv and owns all headers.
async function writeHelper(root: string, workerAuthorityId: string, socketPath: string) {
  const helper = join(root, "relay.mjs");
  await writeFile(
    helper,
    `
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
registerHooks({ load(url, context, next) {
  if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, context);
  const source = stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform', sourceUrl: url });
  return { format: 'module', source, shortCircuit: true };
}});
const { runPeerRelay } = await import(${moduleUrl("./peerRelay.entry.ts")});
const { assertPrivateRelaySocket } = await import(${moduleUrl("./clientRelay.credentials.ts")});
await runPeerRelay({
  argv: process.argv.slice(2), stdin: process.stdin, stdout: process.stdout,
  resolveSocket: async (id) => {
    if (id !== ${JSON.stringify(workerAuthorityId)}) throw new Error('Unexpected worker');
    return assertPrivateRelaySocket(${JSON.stringify(socketPath)});
  },
});
`,
    { flag: "wx", mode: 0o600 },
  );
  return helper;
}

function requester(
  pairing: PeerPairing,
  adapters: ReturnType<typeof makeProductionPeerOwnerAdapters>,
  shutdown: AbortSignal,
) {
  return async (
    action: "delegate" | "status" | "cancel",
    body: unknown,
    options: Parameters<typeof sendPeerRequest>[3] = {},
  ) => {
    const signals = [shutdown, AbortSignal.timeout(Math.min(options.deadlineMs ?? 35_000, 35_000))];
    if (options.signal) signals.push(options.signal);
    const signal = AbortSignal.any(signals);
    signal.throwIfAborted();
    const relay = makeOwnedPeerRelaySshChannels(pairing, adapters.relayOwner);
    try {
      const channel = await relay.openChannel(signal);
      return await sendPeerRequest(channel.stream, action, body, { signal });
    } finally {
      await relay.dispose();
    }
  };
}

interface Live extends Backends {
  registration: SshOwnerProductionRegistration;
  transport: ReturnType<typeof makeSshPeerTransport>;
  socketPath: string;
  pairing: PeerPairing;
  grant: PeerGrant;
  request: ReturnType<typeof requester>;
}

async function serve(
  root: string,
  options: Options,
  coordinatorOwner: BackendInstanceShape,
  workerOwner: BackendInstanceShape,
  ready: (live: Live) => Promise<void>,
  shutdown: AbortSignal,
) {
  const coordinator = await loadRemoteBackendIdentity(coordinatorOwner);
  const worker = await loadRemoteBackendIdentity(workerOwner);
  const workerAuthorityId = worker.authority.authorityId;
  const coordinatorAuthorityId = coordinator.authority.authorityId;
  if (
    workerAuthorityId === coordinatorAuthorityId ||
    worker.authority.keyFingerprint === coordinator.authority.keyFingerprint
  )
    throw new Error("Expected independent backend authorities");
  const workspaceRoot = join(root, "workspace");
  const socketPath = join(root, "worker", "remote-peer.sock");
  await mkdir(workspaceRoot, { mode: 0o700 });
  const helperEntry = await writeHelper(root, workerAuthorityId, socketPath);
  const dir = join(root, "ssh");
  const { target } = await startPrivateSshd(dir, false, join(dir, "sshd.log"));
  const authorized = join(dir, "authorized_keys");
  await writeFile(authorized, "");
  const [type, keyData] = (await readFile(join(dir, "host_key.pub"), "utf8")).trim().split(" ");
  if (type !== "ssh-ed25519" || !keyData || target.host !== "127.0.0.1")
    throw new Error("Invalid private host");
  const pinnedHostKey = `${type} ${keyData}`;
  const { host, port, user } = target;
  await writeFile(target.knownHostsFile, `[${host}]:${port} ${pinnedHostKey}\n`);
  await withProductionV2Owner(target, 1, async ({ handle }) => {
    const registration = {
      handle,
      descriptorFor: async () => undefined,
    } as unknown as SshOwnerProductionRegistration;
    let current: PeerPairing | undefined;
    const adapters = makeProductionPeerOwnerAdapters({
      owner: () => registration,
      getPairing: async (id) => (current?.pairingId === id ? current : undefined),
    });
    const { publicKey, fingerprint: coordinatorKeyFingerprint } =
      await adapters.keyOwner.ensurePeerCoordinatorKey();
    const backends = { coordinator, worker, coordinatorOwner, workerOwner, workspaceRoot };
    const grant = await options.issueGrant({
      ...backends,
      publicKey,
      coordinatorKeyFingerprint,
    });
    if (
      grant.workerAuthorityId !== workerAuthorityId ||
      grant.coordinatorAuthorityId !== coordinatorAuthorityId ||
      grant.coordinatorKeyFingerprint !== coordinatorKeyFingerprint ||
      grant.revokedAt !== null ||
      !(Date.parse(grant.expiresAt) > Date.now()) ||
      !grant.ceiling.workspaceRoots.includes(workspaceRoot) ||
      !grant.ceiling.providers.includes("codex")
    )
      throw new Error("Grant does not bind this peer enrollment");
    const presented = await adapters.hostKeyOwner.inspectPeerHostKey(host, port);
    if (presented?.publicKey !== pinnedHostKey) throw new Error("Private host pin mismatch");
    const at = new Date().toISOString();
    const pairing: PeerPairing = Object.freeze({
      pairingId: randomUUID(),
      label: "worker-one",
      workerAuthorityId,
      host,
      port,
      user,
      pinnedHostKey,
      hostKeyFingerprint: sshHostKeyFingerprint(pinnedHostKey),
      hostKeyConfirmedAt: at,
      workspaceRoot,
      provider: "codex",
      runtimeMode: "approval-required",
      coordinatorKeyFingerprint,
      grantId: grant.grantId,
      grantRecordedAt: at,
      grantRevokedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    await adapters.approvePin({ ...pairing, pinnedHostKey });
    try {
      const line = peerAuthorizedKeysLine({
        nodeBinary: process.execPath,
        helperEntry,
        workerAuthorityId,
        grantId: grant.grantId,
        coordinatorAuthorityId,
        publicKey,
      });
      await writeFile(authorized, `${line}\n`);
      current = pairing;
      await ready({
        ...backends,
        registration,
        transport: makeSshPeerTransport({ owner: adapters.relayOwner }),
        socketPath,
        pairing,
        grant,
        request: requester(pairing, adapters, shutdown),
      });
    } finally {
      current = undefined;
      await writeFile(authorized, "");
      await adapters.revokePin(pairing.pairingId);
    }
  });
}

export async function openPeerScopedSsh(options: Options) {
  if (process.platform !== "darwin") throw new Error("Requires the private macOS sshd fixture");
  const root = await mkdtemp("/private/tmp/bb-peer-");
  const shutdown = new AbortController();
  let publish!: (live: Live) => void;
  const opened = new Promise<Live>((resolve) => {
    publish = resolve;
  });
  const ready = async (live: Live) => {
    publish(live);
    if (!shutdown.signal.aborted)
      await new Promise<void>((resolve) =>
        shutdown.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
  };
  let restartOwners!: () => Promise<{
    coordinator: BackendInstanceShape;
    worker: BackendInstanceShape;
  }>;
  const lifetime = withIdentity(join(root, "coordinator"), 49321, (coordinator, renewA) =>
    withIdentity(join(root, "worker"), 49322, (worker, renewB) => {
      restartOwners = async () => ({ coordinator: await renewA(), worker: await renewB() });
      return serve(root, options, coordinator, worker, ready, shutdown.signal);
    }),
  ).finally(() => rm(root, { recursive: true, force: true }));
  const close = () => {
    shutdown.abort();
    return lifetime;
  };
  const live = await Promise.race([
    opened,
    lifetime.then((): never => {
      throw new Error("SSH owner exited before enrollment");
    }),
  ]);
  onTestFinished(close);
  return { ...live, restartOwners, close };
}
