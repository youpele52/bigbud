import { nativeModeGroup } from "../../providerModeGroups.native.ts";
import { nativeAccessGroup } from "../../providerModeGroups.nativeAccess.ts";

export function ohMyPiModeGroup() {
  return nativeModeGroup({
    source: "seed",
    apply: "next-turn",
    defaultId: "chat",
    planId: "plan",
    choices: [
      { id: "chat", label: "Chat" },
      { id: "plan", label: "Plan", interaction: "plan" },
    ],
  });
}

export function ohMyPiPermissionsGroup() {
  return nativeAccessGroup({
    id: "permissions",
    source: "seed",
    apply: "restart-session",
    defaultId: "native",
    planSupported: true,
    // Never map an inherited level to the unknown effective permissions of the user's profile.
    legacyProfiles: {
      "approval-required": "always-ask",
      "auto-accept-edits": "write",
      "full-access": "yolo",
    },
    choices: [
      {
        id: "native",
        label: "Provider default",
        description: "Use oh-my-pi settings, which allow full access by default",
        grantsAccess: "full-access",
      },
      {
        id: "always-ask",
        label: "Always ask",
        description: "Ask before writes and execution",
        grantsAccess: "approval-required",
      },
      {
        id: "write",
        label: "Write",
        description: "Allow reads and write-tier tools, including MCP; ask before execution",
        grantsAccess: "auto-accept-edits",
      },
      {
        id: "yolo",
        label: "Yolo",
        description: "Allow ordinary tool calls without asking",
        grantsAccess: "full-access",
      },
    ],
  });
}
