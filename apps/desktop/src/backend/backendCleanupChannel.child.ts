import type { ChildProcess } from "node:child_process";
import type { Duplex } from "node:stream";
import { attachBackendCleanupChannel } from "./backendCleanupChannel";

export function attachCleanupChannelToBackend(child: ChildProcess): void {
  const stream = (child.stdio as ReadonlyArray<unknown>)[8];
  if (stream && typeof stream === "object" && "write" in stream && "on" in stream) {
    attachBackendCleanupChannel(stream as Duplex);
  }
}
