import type { WhatsNewSection } from "@bigbud/shared/changelog";
import { ArrowUpRightIcon } from "lucide-react";
import { useId, useRef, type ReactNode } from "react";

import { useWhatsNewStore, type WhatsNewOpening } from "../../stores/ui/whatsNew.store";
import { ABOUT_CHANGELOG_URL } from "../settings/AboutSettingsSection.links";
import { BigbudLogo } from "../sidebar/SidebarProjectItem";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleRowTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { closeWhatsNew, openLinkFromWhatsNew } from "./WhatsNewDialog.actions";
import { describeWhatsNew } from "./WhatsNewDialog.logic";
import { WhatsNewMarkdown } from "./WhatsNewDialog.markdown";
import { WhatsNewNameCard } from "./WhatsNewDialog.nameCard";

/** Release notes shown once after an update, or from Help. Mounted once at the app root. */
export function WhatsNewDialog() {
  const open = useWhatsNewStore((state) => state.open);
  const opening = useWhatsNewStore((state) => state.opening);
  const currentVersion = useWhatsNewStore((state) => state.currentVersion);
  const titleRef = useRef<HTMLHeadingElement>(null);

  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeWhatsNew();
      }}
    >
      {/* Focus starts on the title, so a key pressed while typing cannot dismiss the dialog. */}
      <DialogPopup className="max-w-[max(32rem,50vw)]" data-whats-new="" initialFocus={titleRef}>
        <DialogHeader className="shrink-0 items-center text-center">
          <BigbudLogo decorative className="h-5.5" />
          <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">
            What's new in bigbud
          </DialogTitle>
          {opening ? (
            <DialogDescription>
              {describeWhatsNew({ ...opening, currentVersion })}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogPanel>{opening ? <WhatsNewContent opening={opening} /> : null}</DialogPanel>
        <DialogFooter className="shrink-0 sm:justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => openLinkFromWhatsNew(ABOUT_CHANGELOG_URL)}
          >
            <ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
            Full changelog
          </Button>
          <Button size="sm" onClick={closeWhatsNew}>
            Got it
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function WhatsNewContent({ opening }: { opening: WhatsNewOpening }) {
  const { notes, offerName } = opening;
  return (
    <div className="space-y-5">
      {offerName ? <WhatsNewNameCard /> : null}
      <ul className="space-y-4">
        {notes.highlights.map((highlight) => (
          <li key={highlight.title}>
            <ExpandableSection
              heading="h3"
              title={highlight.title}
              summary={highlight.summary}
              section={highlight.section}
            />
          </li>
        ))}
      </ul>
      {notes.otherSections.length > 0 ? (
        <div className="space-y-3 border-t pt-4">
          <h3 className="text-xs text-muted-foreground">More in {notes.version}</h3>
          <ul className="space-y-3">
            {notes.otherSections.map((section) => (
              <li key={section.id}>
                <ExpandableSection heading="h4" title={section.title} section={section} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function ExpandableSection({
  heading: Heading,
  title,
  summary,
  section,
}: {
  heading: "h3" | "h4";
  title: string;
  summary?: string;
  section: WhatsNewSection;
}): ReactNode {
  const summaryId = useId();
  return (
    <Collapsible>
      <Heading className="flex">
        <CollapsibleRowTrigger aria-describedby={summary ? summaryId : undefined}>
          <span className="min-w-0 text-sm font-medium wrap-anywhere">{title}</span>
        </CollapsibleRowTrigger>
      </Heading>
      {summary ? (
        <div id={summaryId} className="ps-5 pt-1">
          <WhatsNewMarkdown text={summary} className="text-muted-foreground" />
        </div>
      ) : null}
      <CollapsiblePanel>
        <div className="ps-5 pt-2">
          <WhatsNewMarkdown text={section.markdown} />
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
