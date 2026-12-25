/** Runs a moment CTA on desktop web, per the CTA matrix in `@bigbud/shared/moments/cta`. */
import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { VisibleMomentCtaAction } from "@bigbud/shared/moments/cta";

import { openLinkFromClick } from "../../lib/openLink";
import { useComposerDraftStore } from "../../stores/composer";
import { ABOUT_CHANGELOG_URL } from "../settings/AboutSettingsSection.links";
import type { SettingsSectionPath } from "../settings/SettingsSidebarNav.items";
import { openWhatsNewFromHelp } from "../whats-new/WhatsNewDialog.actions";
import { isSettingsSectionPath } from "./momentCta.routes";

export interface MomentCtaContext {
  /** The route's thread, which `prefill` writes into. */
  readonly threadId: ThreadId | null;
  readonly navigateToSettings: (route: SettingsSectionPath) => void;
}

export function runMomentCta(action: VisibleMomentCtaAction, context: MomentCtaContext): void {
  switch (action.type) {
    case "whatsNew":
      void openWhatsNewFromHelp(`${ABOUT_CHANGELOG_URL}#whats-new`);
      return;
    case "settings":
      // `resolveMomentCta` already hid unknown routes; this narrows the type and guards direct calls.
      if (isSettingsSectionPath(action.route)) context.navigateToSettings(action.route);
      return;
    case "prefill":
      if (context.threadId)
        useComposerDraftStore.getState().setPrompt(context.threadId, action.text);
      return;
    case "url":
      openLinkFromClick(action.href);
      return;
  }
}
