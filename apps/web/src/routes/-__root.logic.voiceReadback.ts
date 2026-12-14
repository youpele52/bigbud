import type { OrchestrationEvent, ThreadId } from "@bigbud/contracts";
import { publishVoiceReadbackEvents, stopVoiceReadback } from "../components/voice/voiceReadback";
import { resolveSelectedThreadIdFromPath } from "./-__root.bounded-bootstrap";

type VoiceDeliveryBatch = {
  events: ReadonlyArray<OrchestrationEvent>;
  previousSequence: number;
  appliedThrough: number;
  live: boolean;
  ownsThread: boolean;
  ownedThreadId: ThreadId | null;
  pathname: string;
};

export function createVoiceReadbackDelivery() {
  let live = false;

  const setLive = (next: boolean) => {
    live = next;
    if (!live) stopVoiceReadback();
  };

  return {
    setLive,
    isLive(sequence: number | undefined, classify: (sequence: number) => string) {
      return live && sequence !== undefined && classify(sequence) === "apply";
    },
    async recover(recover: () => Promise<void>): Promise<void> {
      setLive(false);
      await recover();
    },
    publish(input: VoiceDeliveryBatch): void {
      if (!input.live || !live) return;
      try {
        const visibleThreadId = input.ownsThread
          ? input.ownedThreadId
          : resolveSelectedThreadIdFromPath(input.pathname, null);
        publishVoiceReadbackEvents(
          input.events.filter(
            (event) =>
              event.sequence > input.previousSequence && event.sequence <= input.appliedThrough,
          ),
          visibleThreadId,
        );
      } catch {
        // Voice is best-effort and must never prevent event acknowledgement.
        setLive(false);
      }
    },
    stop() {
      setLive(false);
    },
  };
}
