import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BUILT_IN_CHATS_PROJECT_ID } from "@bigbud/contracts";
import { createMobileDraftThread } from "../../../../lib/mobileDraftThread";
import { saveMobileMode, mobileDraftModes } from "../../../../screens/MobileThread.modes";
import {
  MobileComposerModes,
  mobileModeBlocksSend,
  type MobileModesProps,
} from "./MobileComposerModes";

const group = {
  id: "mode",
  label: "Mode",
  carriesAccess: true,
  options: [
    {
      id: "default",
      label: "Ask",
      grantsAccess: "approval-required",
      requiresAccess: "approval-required",
    },
    { id: "auto", label: "Auto", grantsAccess: "auto-accept-edits", requiresAccess: "full-access" },
    { id: "locked", label: "Locked", available: false },
  ],
  legacySelection: { "approval-required:default": "default" },
};
const props: MobileModesProps = {
  provider: "claudeAgent",
  thread: null,
  onChange: () => undefined,
  config: { providers: [{ provider: "claudeAgent", modeGroups: [group] }] } as never,
  draft: null,
};
const draft = createMobileDraftThread(BUILT_IN_CHATS_PROJECT_ID);
it("renders advertised names, disables unavailable modes and derives saved access", () => {
  const selected = saveMobileMode(draft, props.provider, { mode: { option: "auto" } });
  const html = renderToStaticMarkup(
    <MobileComposerModes {...props} draft={selected} disabled={false} />,
  );
  expect(html).toMatch(/<option[^>]*selected=""[^>]*>Auto/);
  expect(html).toMatch(/<option[^>]*disabled=""[^>]*>Locked/);
  expect(mobileDraftModes(selected, props.provider, props.config)?.runtimeMode).toBe(
    "auto-accept-edits",
  );
});
it("requires a fresh choice when a saved mode disappears", () => {
  const stale = saveMobileMode(draft, props.provider, { mode: { option: "gone" } });
  expect(mobileModeBlocksSend({ ...props, draft: stale })).toBe(true);
  const html = renderToStaticMarkup(
    <MobileComposerModes {...props} draft={stale} disabled={false} />,
  );
  expect(html).toContain("The saved mode is unavailable");
});

it("keeps the picker locked but allows a pending mode to recover on send", () => {
  const pending = {
    ...props,
    thread: {
      modelSelection: { provider: props.provider },
      pendingSelection: { mode: { option: "auto" } },
    } as never,
  };
  expect(mobileModeBlocksSend(pending)).toBe(false);
  const html = renderToStaticMarkup(<MobileComposerModes {...pending} disabled={false} />);
  expect(html).toContain("Pending mode change");
  expect(html).toMatch(/<select[^>]*disabled/);
});
