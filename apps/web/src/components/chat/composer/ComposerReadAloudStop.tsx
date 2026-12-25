import { createContext, type ReactNode, useContext, useRef } from "react";

import { useVoiceStore } from "../../../stores/voice/voice.store";
import { stopVoiceReadback } from "../../voice/voiceReadback";
import { usePlaybackFeedback } from "../../voice/voiceReadback.playback";
import { useComposerEscapeStop } from "./ComposerEscapeStop.hooks";
import { ComposerEscapeStopHint } from "./ComposerEscapeStopHint";

const ReadAloudOwnsEscapeContext = createContext(false);

/** True while double Escape belongs to read aloud, so it must not also stop the thread. */
export const useReadAloudOwnsEscape = () => useContext(ReadAloudOwnsEscapeContext);

/**
 * Pressing Escape twice, or holding it, stops this window's read aloud: loading the reply, preparing
 * a summary, speaking or paused. The chat that owns the keyboard stops it even when another open
 * chat is being read, and its own double-Escape stop waits until the speech is over.
 */
export function ComposerReadAloudStop({ children }: { readonly children?: ReactNode }) {
  const pendingJob = usePlaybackFeedback(({ value }) => value?.pendingJob);
  const activeJob = useVoiceStore(({ state }) =>
    state?.readback && state.readback.status !== "idle" ? state.readback.job : undefined,
  );
  const job = pendingJob ?? activeJob;
  const active = job !== undefined;
  const anchorRef = useRef<HTMLDivElement>(null);
  const { hintVisible } = useComposerEscapeStop({
    enabled: active,
    anchorRef,
    holdToStop: true,
    onStop: () => stopVoiceReadback(job),
  });

  return (
    <ReadAloudOwnsEscapeContext value={active}>
      <div ref={anchorRef} className="relative">
        {active ? (
          <ComposerEscapeStopHint
            visible={hintVisible}
            text="Press Esc again or hold to stop reading"
          />
        ) : null}
      </div>
      {children}
    </ReadAloudOwnsEscapeContext>
  );
}
