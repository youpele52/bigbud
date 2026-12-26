import type { ComponentType } from "react";
import {
  ArchiveIcon,
  PaletteIcon,
  BellIcon,
  CpuIcon,
  InfoIcon,
  KeyboardIcon,
  Mic2Icon,
  Settings2Icon,
  SmartphoneIcon,
  TerminalIcon,
  WrenchIcon,
} from "lucide-react";
import { SettingsAiIcon } from "./SettingsAiIcon";
import { SETTINGS_ANCHORS, type SettingsAnchorId } from "./settingsAnchor.ids";

export type SettingsSectionPath =
  | "/settings/general"
  | "/settings/appearance"
  | "/settings/notifications"
  | "/settings/providers"
  | "/settings/ai"
  | "/settings/voice"
  | "/settings/terminal"
  | "/settings/keybindings"
  | "/settings/remote"
  | "/settings/archived"
  | "/settings/about"
  | "/settings/maintenance";

export const SETTINGS_NAV_ITEMS: ReadonlyArray<{
  label: string;
  to: SettingsSectionPath;
  icon: ComponentType<{ className?: string }>;
  desktopOnly?: boolean;
  desktopCapability?: "maintenance";
}> = [
  { label: "General", to: "/settings/general", icon: Settings2Icon },
  { label: "Appearance", to: "/settings/appearance", icon: PaletteIcon },
  { label: "Providers", to: "/settings/providers", icon: CpuIcon },
  { label: "AI", to: "/settings/ai", icon: SettingsAiIcon },
  { label: "Voice", to: "/settings/voice", icon: Mic2Icon, desktopOnly: true },
  { label: "Terminal", to: "/settings/terminal", icon: TerminalIcon },
  { label: "Remote", to: "/settings/remote", icon: SmartphoneIcon },
  { label: "Notifications", to: "/settings/notifications", icon: BellIcon },
  { label: "Keybindings", to: "/settings/keybindings", icon: KeyboardIcon },
  {
    label: "Maintenance",
    to: "/settings/maintenance",
    icon: WrenchIcon,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  { label: "Archive", to: "/settings/archived", icon: ArchiveIcon },
  { label: "About", to: "/settings/about", icon: InfoIcon },
];

export const SETTINGS_SEARCH_ITEMS: ReadonlyArray<{
  label: string;
  section: string;
  to: SettingsSectionPath;
  /** Optional deep-link anchor on that page (`settingsAnchor.tsx`). */
  hash?: SettingsAnchorId;
  desktopOnly?: boolean;
  desktopCapability?: "maintenance" | "floatingAssistant" | "caller";
  /** Only in the macOS desktop app. */
  macOnly?: boolean;
  /** Extra search-only terms that are not part of the visible label. */
  keywords?: ReadonlyArray<string>;
}> = [
  { label: "Theme", section: "Appearance", to: "/settings/appearance" },
  { label: "Window material", section: "Appearance", to: "/settings/appearance", macOnly: true },
  { label: "Time format", section: "Appearance", to: "/settings/appearance" },
  { label: "App icon", section: "Appearance", to: "/settings/appearance" },
  { label: "Seasonal icon", section: "Appearance", to: "/settings/appearance" },
  { label: "Moments", section: "Appearance", to: "/settings/appearance" },
  { label: "Diff line wrapping", section: "Appearance", to: "/settings/appearance" },
  { label: "New threads", section: "Threads", to: "/settings/general" },
  { label: "Archive confirmation", section: "Threads", to: "/settings/general" },
  { label: "Delete confirmation", section: "Threads", to: "/settings/general" },
  { label: "Inyosira", section: "Inyosira", to: "/settings/general" },
  { label: "Present target", section: "Inyosira", to: "/settings/general" },
  { label: "Protection after activity", section: "Inyosira", to: "/settings/general" },
  { label: "Automatic thread cleanup", section: "Threads", to: "/settings/general" },
  { label: "Automatically delete old threads", section: "Threads", to: "/settings/general" },
  { label: "Delete eligible threads now", section: "Threads", to: "/settings/general" },
  { label: "Default search engine", section: "Browser", to: "/settings/general" },
  { label: "Maximum browser tabs", section: "Browser", to: "/settings/general" },
  { label: "Terminal", section: "Terminal", to: "/settings/terminal" },
  { label: "Terminal font", section: "Terminal", to: "/settings/terminal" },
  { label: "Terminal font size", section: "Terminal", to: "/settings/terminal" },
  { label: "Default shell profile", section: "Terminal", to: "/settings/terminal" },
  { label: "Command suggestions from history", section: "Terminal", to: "/settings/terminal" },
  {
    label: "When your shell shows its own suggestions",
    section: "Terminal",
    to: "/settings/terminal",
  },
  { label: "AI command suggestions", section: "Terminal", to: "/settings/terminal" },
  { label: "Clear command history", section: "Terminal", to: "/settings/terminal" },
  { label: "Terminal theme", section: "Terminal", to: "/settings/terminal" },
  { label: "Terminal scroll speed", section: "Terminal", to: "/settings/terminal" },
  { label: "Terminal fast scroll speed", section: "Terminal", to: "/settings/terminal" },
  { label: "Full-screen app scroll speed", section: "Terminal", to: "/settings/terminal" },
  { label: "Largest pasted file", section: "Terminal", to: "/settings/terminal" },
  {
    label: "Clipboard requests from terminal programs",
    section: "Terminal",
    to: "/settings/terminal",
  },
  { label: "Terminal ligatures", section: "Terminal", to: "/settings/terminal" },
  { label: "Terminal inline images", section: "Terminal", to: "/settings/terminal" },
  { label: "Predictive typing", section: "Terminal", to: "/settings/terminal" },
  { label: "Terminal GPU rendering", section: "Terminal", to: "/settings/terminal" },
  { label: "Detect when terminal agents finish", section: "Terminal", to: "/settings/terminal" },
  { label: "Terminal agent hooks", section: "Terminal", to: "/settings/terminal" },
  { label: "Learning projects", section: "General", to: "/settings/general" },
  { label: "Learning folder", section: "General", to: "/settings/general" },
  { label: "Saved projects", section: "General", to: "/settings/general" },
  { label: "Task completion toasts", section: "Notifications", to: "/settings/notifications" },
  { label: "System notifications", section: "Notifications", to: "/settings/notifications" },
  { label: "Permission toast duration", section: "Notifications", to: "/settings/notifications" },
  {
    label: "When a permission toast times out",
    section: "Notifications",
    to: "/settings/notifications",
  },
  { label: "Context window warnings", section: "Notifications", to: "/settings/notifications" },
  { label: "Warning threshold", section: "Notifications", to: "/settings/notifications" },
  { label: "Providers", section: "Providers", to: "/settings/providers" },
  { label: "Text generation", section: "AI", to: "/settings/ai" },
  { label: "Stream replies", section: "AI", to: "/settings/ai" },
  { label: "Stream thinking", section: "AI", to: "/settings/ai" },
  { label: "Prompt suggestions", section: "AI", to: "/settings/ai" },
  { label: "Generate suggestions", section: "AI", to: "/settings/ai" },
  { label: "Text generation model", section: "AI", to: "/settings/ai" },
  { label: "Browser", section: "Browser", to: "/settings/general" },
  { label: "Default agent browser", section: "Browser", to: "/settings/general" },
  { label: "bigbud browser", section: "Browser", to: "/settings/general" },
  { label: "System default browser", section: "Browser", to: "/settings/general" },
  { label: "Computer use", section: "AI", to: "/settings/ai" },
  {
    label: "Enable floating assistant",
    section: "AI",
    to: "/settings/ai",
    desktopOnly: true,
    desktopCapability: "floatingAssistant",
  },
  {
    label: "Floating chat model",
    section: "AI",
    to: "/settings/ai",
    desktopOnly: true,
    desktopCapability: "floatingAssistant",
  },
  {
    label: "Floating assistant appearance",
    section: "AI",
    to: "/settings/ai",
    desktopOnly: true,
    desktopCapability: "caller",
    keywords: ["Mascot", "bigbud logo", "Matte black", "Chrome"],
  },
  { label: "Enable desktop automation", section: "AI", to: "/settings/ai" },
  { label: "Check-in interval", section: "AI", to: "/settings/ai" },
  { label: "Action timeout", section: "AI", to: "/settings/ai" },
  { label: "Delegated threads", section: "AI", to: "/settings/ai" },
  { label: "Let agents choose models for delegated threads", section: "AI", to: "/settings/ai" },
  {
    label: "Start threads in projects this thread cannot reach",
    section: "AI",
    to: "/settings/ai",
  },
  { label: "File access", section: "AI", to: "/settings/ai" },
  { label: "Default chat folder", section: "AI", to: "/settings/ai" },
  { label: "Permission level", section: "AI", to: "/settings/ai" },
  { label: "Reset permissions", section: "AI", to: "/settings/ai" },
  ...[
    "macOS permissions",
    "Accessibility",
    "Screen Recording",
    "Microphone",
    "Full Disk Access",
  ].map((label) => ({
    label,
    section: "AI",
    to: "/settings/ai" as const,
    hash: SETTINGS_ANCHORS.macPermissions,
    macOnly: true,
  })),
  { label: "Search", section: "Search", to: "/settings/general" },
  { label: "Search this computer", section: "Search", to: "/settings/general" },
  { label: "Search connected remote backends", section: "Search", to: "/settings/general" },
  { label: "Voice", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Voice dictation", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Speech models", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Speech to text models", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Read aloud", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Reading mode", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Text to speech models", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Kokoro", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Kitten", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Pocket TTS", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Speaking rate", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Reading options", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Microphone permission", section: "Voice", to: "/settings/voice", desktopOnly: true },
  { label: "Voice shortcut", section: "Voice", to: "/settings/voice", desktopOnly: true },
  {
    label: "Text cleanup after dictation",
    section: "Voice",
    to: "/settings/voice",
    desktopOnly: true,
  },
  {
    label: "Live transcription previews",
    section: "Voice",
    to: "/settings/voice",
    desktopOnly: true,
  },
  { label: "Keybindings", section: "Keybindings", to: "/settings/keybindings" },
  { label: "Mobile remote", section: "Remote", to: "/settings/remote" },
  { label: "Enable mobile remote control", section: "Remote", to: "/settings/remote" },
  { label: "Tailscale remote backend", section: "Remote", to: "/settings/remote" },
  { label: "Mobile app URL", section: "Remote", to: "/settings/remote" },
  { label: "Backend URL", section: "Remote", to: "/settings/remote" },
  { label: "Active sessions", section: "Remote", to: "/settings/remote" },
  {
    label: "Remote backend",
    section: "Remote",
    to: "/settings/remote",
    hash: SETTINGS_ANCHORS.remoteBackend,
  },
  {
    label: "Set up a remote backend",
    section: "Remote",
    to: "/settings/remote",
    hash: SETTINGS_ANCHORS.remoteBackend,
  },
  {
    label: "Maintenance",
    section: "Maintenance",
    to: "/settings/maintenance",
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "Automatic checks",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenanceSchedule,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "Check frequency",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenanceSchedule,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "Download and install window",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenanceSchedule,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "When an update fails",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenanceSchedule,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "Programs",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenancePrograms,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "Managed components",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenanceManaged,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "Missing dependencies",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenanceMissing,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "Repair status",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenanceRepairs,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  {
    label: "Maintenance history",
    section: "Maintenance",
    to: "/settings/maintenance",
    hash: SETTINGS_ANCHORS.maintenanceHistory,
    desktopOnly: true,
    desktopCapability: "maintenance",
  },
  { label: "Archived threads", section: "Archive", to: "/settings/archived" },
  { label: "About", section: "About", to: "/settings/about" },
  { label: "Version", section: "About", to: "/settings/about" },
  { label: "Changelog", section: "About", to: "/settings/about" },
  { label: "Welcome tour", section: "About", to: "/settings/about" },
  { label: "Links", section: "About", to: "/settings/about" },
  { label: "Diagnostics", section: "About", to: "/settings/about" },
];
