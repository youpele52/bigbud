import { APP_MOMENT_BANNER_CLASS_NAMES, MomentBanner, MomentLayer } from "@bigbud/moments-ui/react";
import { resolveMomentCta } from "@bigbud/shared/moments/cta";
import { useNavigate } from "@tanstack/react-router";

import { useActiveThreadIdFromRoute } from "../../hooks/useActiveThreadIdFromRoute";
import { useServerSettings } from "../../rpc/serverState";
import { useComposerDraftStore } from "../../stores/composer";
import { Button } from "../ui/button";
import { runMomentCta } from "./momentCta";
import { isSettingsSectionPath } from "./momentCta.routes";
import { useActiveMoment } from "./useActiveMoment";
import { useDocumentHidden } from "./useDocumentHidden";

/**
 * The moment on the desktop main new chat. `ChatGreeting` mounts it only while the greeting is
 * eligible and outside the side chat. Fades while the route thread has a draft, pauses while the
 * window is hidden, and renders the still variant for "Still only".
 */
export function ChatGreetingMoment({ random }: { readonly random?: () => number } = {}) {
  const mode = useServerSettings().moments;
  const moment = useActiveMoment({
    enabled: mode !== "off",
    ...(random ? { random } : {}),
  });
  const threadId = useActiveThreadIdFromRoute();
  const draftIsEmpty = useComposerDraftStore(
    (state) => threadId === null || (state.draftsByThreadId[threadId]?.prompt ?? "").length === 0,
  );
  const hidden = useDocumentHidden();
  const navigate = useNavigate();
  if (mode === "off" || !moment) return null;
  const cta = resolveMomentCta(moment.cta, "desktop", {
    draftIsEmpty,
    isKnownSettingsRoute: isSettingsSectionPath,
  });
  return (
    <div
      className="absolute inset-0"
      data-moment-id={moment.id}
      data-moment-still={mode === "still" ? "true" : undefined}
      data-moment-paused={hidden ? "true" : undefined}
    >
      <MomentLayer moment={moment} faded={!draftIsEmpty} />
      <MomentBanner
        moment={moment}
        cta={cta}
        classNames={APP_MOMENT_BANNER_CLASS_NAMES}
        renderAction={(visible) => (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              runMomentCta(visible.action, {
                threadId,
                navigateToSettings: (route) => void navigate({ to: route }),
              })
            }
          >
            {visible.label}
          </Button>
        )}
      />
    </div>
  );
}
