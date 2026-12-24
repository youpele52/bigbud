import { createHash } from "node:crypto";
import type { Socket } from "node:net";
import { Transform } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { descriptorServesTarget } from "../ssh/sshOwnerProductionTargets.ts";
import { matchesScopedWorkspacePlatform } from "./remoteAgentScopedTarget.ts";
import {
  makeRemoteAgentOwnerExec,
  type RemoteAgentOwnerControlDependencies,
} from "./remoteAgentControl.owner.ts";
import { parseRemoteAgentRegistry } from "./remoteAgentInstall.registry.ts";
import { remoteAgentRuntimeEqual, type RemoteAgentRuntime } from "./remoteAgentRuntime.ts";
import { decodeDelimitedFrame, encodeDelimitedFrame } from "./remoteAgentProtocol.codec.ts";
import {
  REMOTE_AGENT_DEFAULT_MAX_FRAME_BYTES,
  REMOTE_AGENT_PROTOCOL_MAJOR,
  type RemoteAgentFrame,
} from "./remoteAgentProtocol.ts";

const denied = () => new Error("Dedicated scoped workspace lease refused.");

// Read through the same owner/descriptor as the open. The fixed launch recipe checks
// this exact registry snapshot again on the host. No installation, repair or fallback.
export async function bindScopedWorkspace(
  dependencies: RemoteAgentOwnerControlDependencies,
  id: string,
  runtime: RemoteAgentRuntime,
  signal?: AbortSignal,
) {
  const live = dependencies.owner();
  if (
    !live?.handle.capabilities?.has("workspace.scopedLease") ||
    !id ||
    runtime.origin !== "managed"
  )
    throw denied();
  const descriptor = structuredClone(await live.descriptorFor(id));
  if (!descriptorServesTarget(descriptor, id) || dependencies.owner() !== live) throw denied();
  signal?.throwIfAborted();
  const pinned = { ...live, descriptorFor: async () => descriptor };
  const { stdout } = await makeRemoteAgentOwnerExec(
    { ...dependencies, owner: () => pinned },
    id,
  )({ kind: "readOnlyStatus" });
  const registry = parseRemoteAgentRegistry(stdout);
  const selected = registry.builds.find((build) => build.id === registry.current);
  if (
    registry.removal ||
    !selected?.authenticated ||
    selected.health !== "healthy" ||
    selected.binary !== "present" ||
    !remoteAgentRuntimeEqual(selected.runtime, runtime)
  )
    throw denied();
  if (!isDeepStrictEqual(descriptor, await live.descriptorFor(id)) || dependencies.owner() !== live)
    throw denied();
  signal?.throwIfAborted();
  return {
    bound: live.handle.target(descriptor, { signal: undefined }),
    registrySha256: createHash("sha256").update(stdout).digest("hex"),
  };
}

const capabilities = new Set([
  "workspace.scoped-only",
  "workspace.scoped-read",
  "workspace.scoped-list",
  "workspace.scoped-create",
  "workspace.scoped-metadata",
]);
const requests = new Set([
  "scopedReadBindRequest",
  "scopedReadRequest",
  "scopedListBindRequest",
  "scopedListRequest",
  "scopedCreateStageRequest",
  "scopedCreatePublishRequest",
  "scopedCreateReleaseRequest",
  "scopedCopyOpenRequest",
  "scopedCopyStepRequest",
  "scopedPublicationRequest",
  "scopedMetadataRequest",
]);
const replies = new Set([
  "scopedReadResponse",
  "scopedListResponse",
  "scopedCreateResponse",
  "scopedCreateReleaseResponse",
  "scopedCopyResponse",
  "scopedPublicationResponse",
  "scopedMetadataResponse",
]);

// Never hand out the raw socket on this route. Forward only a validated, re-encoded
// scoped frame, so an unknown protobuf field cannot change the remote oneof selection.
function framed(check: (frame: RemoteAgentFrame) => boolean) {
  const header = Buffer.alloc(4);
  let frame = header;
  let used = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      try {
        let start = 0;
        while (start < chunk.length) {
          const count = chunk.copy(frame, used, start, start + frame.length - used);
          used += count;
          start += count;
          if (used !== frame.length) continue;
          if (frame === header) {
            const length = header.readUInt32BE();
            if (!length || length > REMOTE_AGENT_DEFAULT_MAX_FRAME_BYTES) throw denied();
            frame = Buffer.allocUnsafe(length + 4);
            header.copy(frame);
            continue;
          }
          const decoded = decodeDelimitedFrame(frame);
          if (!check(decoded)) throw denied();
          this.push(encodeDelimitedFrame(decoded));
          used = 0;
          frame = header;
        }
        done();
      } catch {
        done(denied());
      }
    },
    flush(done) {
      done(used ? denied() : undefined);
    },
  });
}

export function scopedWorkspacePipes(socket: Socket, runtime: RemoteAgentRuntime) {
  let receipts = false;
  let retire = false;
  let phase: "opening" | "negotiating" | "ready" = "opening";
  const stdin = framed((frame) => {
    if (phase === "ready")
      return (
        requests.has(frame.type) &&
        (frame.type !== "scopedPublicationRequest" ||
          (receipts && (frame.value.action !== "retire" || retire)))
      );
    if (
      phase !== "opening" ||
      frame.type !== "clientHello" ||
      frame.value.protocolMajor !== REMOTE_AGENT_PROTOCOL_MAJOR
    )
      return false;
    phase = "negotiating";
    return true;
  });
  const stdout = framed((frame) => {
    if (phase === "ready")
      return (
        replies.has(frame.type) &&
        (frame.type !== "scopedPublicationResponse" ||
          (receipts && (frame.value.status !== "retired" || retire)))
      );
    if (phase !== "negotiating" || frame.type !== "agentHello") return false;
    const hello = frame.value;
    if (
      hello.protocolMajor !== REMOTE_AGENT_PROTOCOL_MAJOR ||
      hello.agentVersion !== runtime.version ||
      hello.buildDigest !== runtime.buildDigest ||
      !matchesScopedWorkspacePlatform(runtime.targetTriple, hello) ||
      !hello.agentEpoch ||
      hello.capabilities.length !== capabilities.size ||
      new Set(hello.capabilities.map((cap) => cap.name)).size !== capabilities.size ||
      !hello.capabilities.every(
        (cap) =>
          cap.major === 1 &&
          capabilities.has(cap.name) &&
          (cap.name !== "workspace.scoped-create" || cap.minor >= 1),
      )
    )
      return false;
    receipts = hello.capabilities.some((c) => c.name === "workspace.scoped-create" && c.minor >= 3);
    retire = hello.capabilities.some((c) => c.name === "workspace.scoped-create" && c.minor >= 4);
    phase = "ready";
    return true;
  });
  for (const pipe of [stdin, stdout]) pipe.on("error", () => socket.destroy());
  socket.on("error", (error) => {
    stdin.destroy(error);
    stdout.destroy(error);
  });
  stdin.pipe(socket);
  socket.pipe(stdout);
  return { stdin, stdout };
}
