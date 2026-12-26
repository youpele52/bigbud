import type { DesktopSystemPermission } from "@bigbud/contracts/server/ipc.desktopSystemPermissions.ts";
import { ArrowUpRightIcon, ShieldCheckIcon } from "lucide-react";

import { isMacDesktopApp } from "../../lib/macDesktopApp";
import { openSystemPermission, useSystemPermissions } from "../../lib/systemPermissions";
import { Button } from "../ui/button";
import {
  PERMISSION_STATE_COPY,
  permissionState,
  summarizePermissions,
  type TrackedPermission,
} from "./MacPermissionsSettingsSection.logic";
import { SettingsAnchorLink, useSettingsAnchorTarget } from "./settingsAnchor";
import { SETTINGS_ANCHORS } from "./settingsAnchor.ids";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const ROWS: ReadonlyArray<{
  readonly permission: DesktopSystemPermission;
  readonly title: string;
  readonly description: string;
}> = [
  {
    permission: "accessibility",
    title: "Accessibility",
    description: "Lets dictation paste into other apps, and lets agents control apps.",
  },
  {
    permission: "screen-recording",
    title: "Screen Recording",
    description: "Lets agents see app windows, and lets you add screenshots to a chat.",
  },
  {
    permission: "microphone",
    title: "Microphone",
    description: "Lets you dictate. Reading replies aloud does not need it.",
  },
  {
    permission: "full-disk-access",
    title: "Full Disk Access",
    description:
      "Optional. Lets agents and search read protected folders without macOS asking for each one.",
  },
];

/** The one place for macOS privacy access; every feature that needs some links here. */
export function MacPermissionsSettingsSection() {
  return isMacDesktopApp() ? <MacPermissionsSection /> : null;
}

function MacPermissionsSection() {
  const status = useSystemPermissions();
  const targeted = useSettingsAnchorTarget(SETTINGS_ANCHORS.macPermissions);
  const pageName = status?.accessibilityPageName ?? "Accessibility";

  const hint = (permission: DesktopSystemPermission) => {
    if (permission === "accessibility") {
      const renamed =
        pageName === "Accessibility" ? "" : `This version of macOS calls it “${pageName}”. `;
      const stale =
        permissionState(status, permission) === "denied"
          ? "Already on in System Settings? Remove bigbud there with −, then add it again."
          : "";
      return `${renamed}${stale}`.trim();
    }
    return permission === "screen-recording" && permissionState(status, permission) === "denied"
      ? "Just allowed it? Quit and reopen bigbud."
      : "";
  };

  return (
    <SettingsSection
      id={SETTINGS_ANCHORS.macPermissions}
      title="macOS permissions"
      icon={<ShieldCheckIcon className="size-3" />}
    >
      {ROWS.map(({ permission, title, description }) => {
        const state =
          permission === "full-disk-access"
            ? null
            : PERMISSION_STATE_COPY[permissionState(status, permission)];
        const note = hint(permission);
        return (
          <SettingsRow
            key={permission}
            forceVisible={targeted}
            title={title}
            description={description}
            searchTerms={["permission", "privacy", "system settings"]}
            status={
              state ? (
                <span role="status">
                  <span className={state.className}>{state.label}</span>
                  {note ? ` · ${note}` : null}
                </span>
              ) : undefined
            }
            control={
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                aria-label={`Open ${title} settings`}
                onClick={() => void openSystemPermission(permission)}
              >
                <ArrowUpRightIcon className="size-3" />
                Open settings
              </Button>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

export function MacPermissionsLink() {
  return (
    <SettingsAnchorLink anchorId={SETTINGS_ANCHORS.macPermissions}>
      Go to macOS permissions
    </SettingsAnchorLink>
  );
}

/** Live summary of the access one feature needs, with a link to the section. */
export function MacPermissionsSummary({
  permissions,
}: {
  permissions: ReadonlyArray<TrackedPermission>;
}) {
  const summary = summarizePermissions(useSystemPermissions(), permissions);
  return (
    <span>
      <span role="status" className={summary.className}>
        {summary.text}
      </span>{" "}
      <MacPermissionsLink />
    </span>
  );
}
