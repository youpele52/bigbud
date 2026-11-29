import { DesktopSupervisorConnectionError } from "./desktopSupervisorConnection.ts";
import type { DesktopSupervisorDeliverySession } from "./desktopSupervisorDelivery.session.ts";
import type {
  DesktopSupervisorDeliveryLog,
  DesktopSupervisorOwner,
} from "./desktopSupervisorDelivery.types.ts";
import type {
  DesktopSupervisorFrame,
  DesktopSupervisorLinkState,
} from "./desktopSupervisorProtocol.ts";

export const DESKTOP_SUPERVISOR_LINK_SUSPECT_REASON = "supervisor_link_suspect";
export const DESKTOP_SUPERVISOR_LINK_RECOVERED_REASON = "supervisor_link_recovered";
export const DESKTOP_SUPERVISOR_LINK_RECONNECT_REASON = "supervisor_link_reconnect";

/**
 * Consumes the link snapshots a protocol 1.5 supervisor pushes when it stops hearing from this
 * server. A `suspect` link tells every attached renderer it is reconnecting before any
 * acknowledgement times out, and a later `live` clears that. A `reconnecting` link is the
 * supervisor's ForceReconnect: the client is invalidated and each attached session starts the
 * existing bounded restart. Older supervisors never push, so nothing here runs for them.
 */
export class DesktopSupervisorLinkMonitor {
  private state: DesktopSupervisorLinkState = "unspecified";
  private readonly warned = new Set<DesktopSupervisorDeliverySession>();

  constructor(
    private readonly input: {
      readonly sessions: () => Iterable<DesktopSupervisorDeliverySession>;
      readonly forceReconnect: (client: DesktopSupervisorOwner, cause: Error) => void;
      readonly log: DesktopSupervisorDeliveryLog;
    },
  ) {}

  get linkState(): DesktopSupervisorLinkState {
    return this.state;
  }

  /** Handles a snapshot pushed by the current client. Other frames are ignored. */
  observe(frame: DesktopSupervisorFrame, client: DesktopSupervisorOwner): void {
    if (frame.type !== "metricsSnapshot") return;
    const next = frame.value?.linkState;
    if (!next || next === "unspecified" || next === this.state) return;
    const previous = this.state;
    this.state = next;
    this.input.log("desktop supervisor link state changed", {
      previous,
      state: next,
      silenceMs: frame.value?.linkSilenceMs ?? 0,
    });
    if (next === "suspect") this.warnAttached(client);
    else if (next === "reconnecting") this.reconnect(client);
    else if (next === "live") this.clearWarnings(client);
  }

  /**
   * Forgets link state when the client is replaced or invalidated. Sessions already told they
   * are reconnecting restart now, so an idle one is not left showing `reconnecting` until its
   * next batch.
   */
  reset(): void {
    this.state = "unspecified";
    const warned = [...this.warned].filter((session) => !session.closed);
    this.warned.clear();
    for (const session of warned) {
      session.requestRecovery(DESKTOP_SUPERVISOR_LINK_RECONNECT_REASON);
    }
  }

  private attached(client: DesktopSupervisorOwner): DesktopSupervisorDeliverySession[] {
    return [...this.input.sessions()].filter(
      (session) =>
        !session.closed && session.route === "supervisor" && session.isAttachedTo(client),
    );
  }

  private warnAttached(client: DesktopSupervisorOwner): void {
    for (const session of this.warned) if (session.closed) this.warned.delete(session);
    for (const session of this.attached(client)) {
      if (this.warned.has(session)) continue;
      this.warned.add(session);
      void session.emitLifecycle("reconnecting", DESKTOP_SUPERVISOR_LINK_SUSPECT_REASON);
    }
  }

  private clearWarnings(client: DesktopSupervisorOwner): void {
    const attached = new Set(this.attached(client));
    for (const session of this.warned) {
      if (attached.has(session)) {
        void session.emitLifecycle("live", DESKTOP_SUPERVISOR_LINK_RECOVERED_REASON);
      }
    }
    this.warned.clear();
  }

  private reconnect(client: DesktopSupervisorOwner): void {
    const attached = this.attached(client);
    this.input.forceReconnect(
      client,
      new DesktopSupervisorConnectionError("supervisor requested a reconnect", "link_reconnect"),
    );
    for (const session of attached) {
      session.requestRecovery(DESKTOP_SUPERVISOR_LINK_RECONNECT_REASON);
    }
  }
}
