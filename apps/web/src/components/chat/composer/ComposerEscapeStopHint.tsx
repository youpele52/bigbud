import { cn } from "~/lib/utils";
import { SOLID_FLOATING_SURFACE_CLASS_NAME } from "../../ui/solidSurface";

/**
 * Shown after the first Escape while the double-Escape stop is armed. The live region stays
 * mounted with the gesture so screen readers announce the text when it appears; the visual
 * bubble is hidden from assistive technology to avoid a duplicate announcement.
 */
export function ComposerEscapeStopHint({
  visible,
  text = "Press Esc again to stop",
}: {
  readonly visible: boolean;
  readonly text?: string;
}) {
  return (
    <>
      <span role="status" className="sr-only">
        {visible ? text : ""}
      </span>
      {visible ? (
        <span
          aria-hidden="true"
          data-testid="composer-escape-stop-hint"
          className={cn(
            "pointer-events-none absolute right-0 bottom-full z-20 mb-2 whitespace-nowrap rounded-md border px-2 py-1 text-xs text-popover-foreground shadow-md/5",
            SOLID_FLOATING_SURFACE_CLASS_NAME,
          )}
        >
          {text}
        </span>
      ) : null}
    </>
  );
}
