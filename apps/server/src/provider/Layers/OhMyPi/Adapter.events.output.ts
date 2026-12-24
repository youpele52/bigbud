import { createHash, type Hash } from "node:crypto";

// A streaming call may run for hours. Retain a short exact prefix for small / stale
// snapshots and an incremental fingerprint, never the concatenated stream.
const prefixLimit = 4096;
interface Emitted {
  length: number;
  prefix: string;
  hash: Hash;
}

function append(state: Emitted, delta: string) {
  if (state.prefix.length < prefixLimit) {
    // Copy rather than retaining a sliced view of a multi-megabyte frame.
    state.prefix += Buffer.from(
      delta.slice(0, prefixLimit - state.prefix.length),
      "utf16le",
    ).toString("utf16le");
  }
  state.hash.update(delta, "utf16le");
  state.length += delta.length;
}

export class ToolOutput {
  private readonly calls = new Map<string, Emitted>();

  delta(call: string, text: string, snapshot: boolean): string {
    let previous = this.calls.get(call);
    if (previous && snapshot) {
      if (text.length <= previous.prefix.length && previous.prefix.startsWith(text)) return "";
      if (
        text.length >= previous.length &&
        text.startsWith(previous.prefix) &&
        (previous.length === previous.prefix.length ||
          previous.hash
            .copy()
            .digest()
            .equals(
              createHash("sha256").update(text.slice(0, previous.length), "utf16le").digest(),
            ))
      ) {
        text = text.slice(previous.length);
      } else {
        // A non-cumulative update replaces the native progress view.
        previous = undefined;
      }
    }
    if (!previous) {
      previous = { length: 0, prefix: "", hash: createHash("sha256") };
      this.calls.set(call, previous);
    }
    if (text) append(previous, text);
    return text;
  }

  delete(call: string) {
    this.calls.delete(call);
  }
  clear() {
    this.calls.clear();
  }
}
