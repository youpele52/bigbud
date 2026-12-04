import { randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";
import { Effect, Stream } from "effect";
import { readSshOwnerProductionOwner } from "./sshOwnerProductionRegistry.ts";
import { descriptorServesTarget } from "./sshOwnerProductionTargets.ts";

interface FileRef {
  readonly executionTargetId: string;
  readonly cwd: string;
  readonly relativePath: string;
}

// A pull, not a 'data' listener: the bounded Node socket buffer fills when HTTP
// stops pulling, and backpressure reaches the one SSH child through its socket.
async function pull(iterator: AsyncIterator<Buffer>, socket: Socket, signal: AbortSignal) {
  signal.throwIfAborted();
  const abort = () => {
    socket.destroy();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await iterator.next();
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function open(file: FileRef, signal: AbortSignal) {
  const live = readSshOwnerProductionOwner();
  if (!live) throw new Error("SSH owner unavailable");
  if (!live.handle.capabilities?.has("workspace.previewStream")) return undefined;
  const descriptor = await live.descriptorFor(file.executionTargetId);
  if (!descriptorServesTarget(descriptor, file.executionTargetId))
    throw new Error("Wrong preview target");
  signal.throwIfAborted();
  const owner = live.handle.target(descriptor, { signal });
  // Closing must still be dispatchable after the HTTP request was interrupted.
  const cleanup = live.handle.target(descriptor, { signal: undefined });
  const lease = randomBytes(32);
  const ref = {
    executionTargetId: file.executionTargetId,
    workspaceRoot: file.cwd,
    relativePath: file.relativePath,
    lease,
  };
  let socket: Socket | undefined;
  let ownerWatch: NodeJS.Timeout | undefined;
  const close = async () => {
    clearInterval(ownerWatch);
    socket?.destroy();
    // Never reattach or retry a stream against a replacement owner.
    if (live.handle.state() === "open")
      await cleanup.readSshOwnerWorkspaceFile({ ...ref, kind: "streamClose" });
  };
  try {
    const result = await owner.readSshOwnerWorkspaceFile({ ...ref, kind: "streamOpen" }, signal);
    signal.throwIfAborted();
    if (!result.previewSocket) throw new Error("Missing owner preview socket");
    const channel = (socket = connect({ path: result.previewSocket, allowHalfOpen: true }));
    ownerWatch = setInterval(() => {
      if (readSshOwnerProductionOwner() !== live) channel.destroy(new Error("Preview owner lost"));
    }, 500).unref();
    channel.setTimeout(30_000, () => channel.destroy(new Error("Preview metadata timed out")));
    const reader = channel[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    let header = "";
    while (!header.endsWith("\n")) {
      const part = await pull(reader, channel, signal);
      if (part.done || part.value.length + header.length > 64)
        throw new Error("Invalid preview metadata");
      header += part.value.toString("latin1");
    }
    channel.setTimeout(0);
    const match = /^BIGBUD_WORKSPACE_FILE_V1 (0|[1-9]\d*)\n$/.exec(header);
    const sizeBytes = match ? Number(match[1]) : NaN;
    if (!Number.isSafeInteger(sizeBytes)) throw new Error("Invalid preview size");
    signal.throwIfAborted();
    return {
      sizeBytes,
      close,
      span(start: number, length: number) {
        channel.end(`${start} ${length}\n`);
        return Stream.unfold(length, (remaining) =>
          Effect.tryPromise(async (signal) => {
            const part = await pull(reader, channel, signal);
            if (part.done && remaining === 0) return undefined;
            if (part.done || !part.value.length || part.value.length > remaining)
              throw new Error("Incomplete or oversized SSH preview");
            return [part.value, remaining - part.value.length] as const;
          }),
        );
      },
    };
  } catch (cause) {
    await close();
    throw cause;
  }
}

export const acquireOwnerPreview = (file: FileRef) =>
  Effect.acquireRelease(
    Effect.tryPromise((signal) => open(file, signal)),
    (lease) => Effect.promise(async () => lease?.close()),
    { interruptible: true },
  );
