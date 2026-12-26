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

it("shows a separate plan as its own Mode picker beside the permission it keeps", () => {
  const options = [
    ...group.options,
    {
      id: "plan",
      label: "Plan",
      interaction: "plan",
      grantsAccess: "approval-required",
      requiresAccess: "approval-required",
    },
  ];
  const claude = { ...group, label: "Permissions", separatePlan: true, options };
  const config = {
    providers: [{ provider: "claudeAgent", modeGroups: [claude] }],
  } as never;
  const planning = saveMobileMode(draft, props.provider, {
    mode: { option: "plan", base: "auto" },
  });
  const html = renderToStaticMarkup(
    <MobileComposerModes {...props} config={config} draft={planning} disabled={false} />,
  );
  expect(html).toMatch(/aria-label="Mode".*selected=""[^>]*>Plan.*aria-label="Permissions"/);
  expect(html).toMatch(/aria-label="Permissions".*selected=""[^>]*>Auto/);
});
