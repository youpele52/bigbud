import { Effect } from "effect";
import type { RemoteAgentConnection } from "../remote-agent/remoteAgentConnection.ts";
import type { RemoteAgentHello } from "../remote-agent/remoteAgentProtocol.ts";
import { matchesScopedWorkspacePlatform } from "../remote-agent/remoteAgentScopedTarget.ts";
import type { WorkspaceRemoteLease, WorkspaceRemoteParent } from "./WorkspaceRemoteLease.ts";

export type OpenWorkspaceChild = (
  target: string,
  parent: WorkspaceRemoteParent,
  signal: AbortSignal,
) => Promise<{ readonly connection: RemoteAgentConnection; readonly current: () => boolean }>;

const allowed = new Set([
  "workspace.scoped-only",
  "workspace.scoped-metadata",
  "workspace.scoped-list",
  "workspace.scoped-read",
  "workspace.scoped-create",
]);
const capable = (connection: RemoteAgentConnection) =>
  connection.supportsCapability("workspace.scoped-only") &&
  connection.supportsCapability("workspace.scoped-metadata") &&
  (connection.supportsCapability("workspace.scoped-read") ||
    connection.supportsCapability("workspace.scoped-create"));

// Unlike a supervisor the scoped child has no journal and mints its own epoch.
function qualified(hello: RemoteAgentHello, parent: WorkspaceRemoteParent) {
  const { runtime } = parent;
  return (
    matchesScopedWorkspacePlatform(runtime.targetTriple, hello) &&
    hello.agentVersion === runtime.version &&
    hello.buildDigest === runtime.buildDigest &&
    hello.protocolMajor === 1 &&
    hello.protocolMinor >= 12 &&
    hello.agentInstanceId.startsWith("scoped-") &&
    !!hello.agentEpoch &&
    hello.agentEpoch !== parent.agentEpoch &&
    hello.maxJournalBytes === 0 &&
    hello.maxFrameBytes >= 1048576 &&
    hello.capabilities.every((c) => c.major === 1 && allowed.has(c.name))
  );
}

const idleMs = 90_000;
const maxChildren = 8;
interface Slot {
  readonly parent: WorkspaceRemoteParent;
  readonly lifetime: AbortController;
  readonly unsub: Array<() => void>;
  lastUse: number;
  connection?: RemoteAgentConnection;
  ownerCurrent?: () => boolean;
  lease?: WorkspaceRemoteLease;
  pending?: Promise<WorkspaceRemoteLease>;
  waiters: number;
}

/** A bounded child per active target/pin, never a scoped operation on the supervisor. */
export function makeWorkspaceRemoteChildren(open: OpenWorkspaceChild) {
  const slots = new Map<string, Slot>();
  let closed = false;
  let sweep: ReturnType<typeof setInterval> | undefined;
  const retire = (target: string, slot: Slot) => {
    if (slots.get(target) !== slot) return;
    slots.delete(target);
    if (!slots.size && sweep) {
      clearInterval(sweep);
      sweep = undefined;
    }
    slot.lifetime.abort();
    for (const unsubscribe of slot.unsub) unsubscribe();
    slot.connection?.close();
  };
  const valid = (target: string, slot: Slot) =>
    !closed &&
    slots.get(target) === slot &&
    slot.parent.current() &&
    (!slot.ownerCurrent || slot.ownerCurrent()) &&
    Date.now() - slot.lastUse < idleMs;
  const current = (target: string) => {
    const slot = slots.get(target);
    if (!slot) return;
    if (!valid(target, slot)) {
      retire(target, slot);
      return;
    }
    if (!slot.lease) return;
    if (!capable(slot.lease.connection)) {
      retire(target, slot);
      return;
    }
    slot.lastUse = Date.now();
    return slot.lease;
  };
  async function start(target: string, slot: Slot): Promise<WorkspaceRemoteLease> {
    const { parent, lifetime } = slot;
    const stop = () => retire(target, slot);
    const timer = setTimeout(stop, 10_000);
    timer.unref();
    try {
      slot.unsub.push(parent.connection.onFailure(stop));
      lifetime.signal.throwIfAborted();
      const child = await open(target, parent, lifetime.signal);
      if (child.connection === parent.connection) throw new Error("Shared supervisor refused");
      if (lifetime.signal.aborted) {
        child.connection.close();
        throw new Error("Cancelled");
      }
      slot.connection = child.connection;
      slot.ownerCurrent = child.current;
      slot.unsub.push(child.connection.onFailure(stop));
      if (!valid(target, slot)) throw new Error("Inactive owner");
      const hello = await child.connection.handshake();
      if (!valid(target, slot) || !qualified(hello, parent) || !capable(child.connection))
        throw new Error("Unqualified workspace child");
      const lease: WorkspaceRemoteLease = {
        connection: child.connection,
        agentEpoch: hello.agentEpoch,
        platform: hello.os === "macos" ? "darwin" : "linux",
        connectionId: parent.connectionId,
        current: () => current(target) === lease,
        check: parent.check,
      };
      slot.lease = lease;
      return lease;
    } catch (error) {
      stop();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  const acquire = Effect.fn("WorkspaceRemoteChildren.acquire")(function* (
    target: string,
    parent: WorkspaceRemoteParent,
  ) {
    if (closed || !parent.current()) return yield* Effect.fail("offline" as const);
    const previous = slots.get(target);
    if (previous && (previous.parent.connection !== parent.connection || !valid(target, previous)))
      retire(target, previous);
    let slot = slots.get(target);
    if (!slot) {
      if (slots.size >= maxChildren) return yield* Effect.fail("unavailable" as const);
      slot = {
        parent,
        lifetime: new AbortController(),
        unsub: [],
        lastUse: Date.now(),
        waiters: 0,
      };
      slots.set(target, slot);
      sweep ??= setInterval(() => {
        for (const [id, entry] of slots) if (!valid(id, entry)) retire(id, entry);
      }, 1000);
      sweep.unref();
      slot.pending = start(target, slot);
    }
    const entry = slot;
    const pending = entry.pending;
    if (!pending) return yield* Effect.fail("offline" as const);
    entry.waiters++;
    const lease = yield* Effect.tryPromise({
      try: () => pending,
      catch: () => "offline" as const,
    }).pipe(
      Effect.timeout("11 seconds"),
      Effect.mapError(() => "offline" as const),
      Effect.ensuring(
        Effect.sync(() => {
          if (--entry.waiters === 0 && !entry.lease) retire(target, entry);
        }),
      ),
    );
    if (!lease.current()) return yield* Effect.fail("offline" as const);
    yield* lease.check().pipe(Effect.tapError(() => Effect.sync(() => retire(target, entry))));
    return lease;
  });
  return {
    acquire,
    current,
    close: () => {
      closed = true;
      for (const [target, slot] of slots) retire(target, slot);
    },
  };
}
