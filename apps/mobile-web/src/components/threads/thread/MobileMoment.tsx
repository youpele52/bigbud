import type { Moment } from "@bigbud/contracts/moments/feed";
import { APP_MOMENT_BANNER_CLASS_NAMES, MomentBanner, MomentLayer } from "@bigbud/moments-ui/react";
import { useDocumentHidden } from "~/components/moments/useDocumentHidden";

import { mobileMomentCta } from "../../../hooks/useMobileMoments.logic";
import { Button } from "../../ui/button";

/** A moment on the mobile empty thread: only `url` CTAs, opened in a new tab. */
export function MobileMoment({
  moment,
  still,
}: {
  readonly moment: Moment;
  readonly still: boolean;
}) {
  const hidden = useDocumentHidden();
  return (
    <div
      className="absolute inset-0"
      data-moment-id={moment.id}
      data-moment-still={still ? "true" : undefined}
      data-moment-paused={hidden ? "true" : undefined}
    >
      <MomentLayer moment={moment} />
      <MomentBanner
        moment={moment}
        cta={mobileMomentCta(moment)}
        classNames={APP_MOMENT_BANNER_CLASS_NAMES}
        renderAction={(cta) =>
          cta.action.type === "url" ? (
            <Button
              size="sm"
              variant="outline"
              render={<a href={cta.action.href} target="_blank" rel="noopener noreferrer" />}
            >
              {cta.label}
            </Button>
          ) : null
        }
      />
    </div>
  );
}
