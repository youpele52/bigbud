import { TerminalAgentStatusState } from "@bigbud/contracts/workspace/terminal.activity.ts";
import * as Schema from "effect/Schema";
import type { PtyAgentStatus } from "../terminal/Services/PTY.ts";

const MAX_LISTENERS = 8;
const isState = Schema.is(TerminalAgentStatusState);
type Listener = (status: PtyAgentStatus) => void;

function deliver(listener: Listener, status: PtyAgentStatus) {
  try {
    listener(status);
  } catch {
    // An observer cannot interrupt PTY output or other listeners.
  }
}

export class RemoteAgentPtyAgentStatus {
  private readonly listeners = new Set<Listener>();
  private last?: PtyAgentStatus;
  private disconnected = false;

  private snapshot(): PtyAgentStatus | undefined {
    const last = this.last;
    if (!last) return;
    return this.disconnected
      ? { ...last, state: "unknown", revision: last.revision + 1, completedTurn: 0 }
      : { ...last, completedTurn: 0 };
  }

  readonly on = (listener: Listener): (() => void) => {
    if (this.listeners.size >= MAX_LISTENERS) return () => undefined;
    this.listeners.add(listener);
    const snapshot = this.snapshot();
    if (snapshot) deliver(listener, snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  };

  lost(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    const snapshot = this.snapshot();
    if (snapshot) for (const listener of this.listeners) deliver(listener, snapshot);
  }

  emit(status: PtyAgentStatus): void {
    if (
      !isState(status.state) ||
      !Number.isSafeInteger(status.launch) ||
      status.launch < 1 ||
      !Number.isSafeInteger(status.revision) ||
      status.revision < 1 ||
      !Number.isSafeInteger(status.completedTurn) ||
      status.completedTurn < 0 ||
      (status.completedTurn > 0 && status.state !== "finished")
    )
      return;
    const last = this.last;
    if (
      last &&
      (status.launch < last.launch ||
        (status.launch === last.launch && status.revision < last.revision))
    )
      return;
    if (last && status.launch === last.launch && status.revision === last.revision) {
      if (!this.disconnected) return;
      status = { ...status, completedTurn: 0 };
    }
    this.disconnected = false;
    this.last = status;
    for (const listener of this.listeners) deliver(listener, status);
  }
}
