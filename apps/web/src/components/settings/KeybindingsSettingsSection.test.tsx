import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  configPath: "/project/keybindings.json",
  keybindings: [
    {
      command: "settings.toggle" as const,
      shortcut: {
        key: ",",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        modKey: true,
      },
    },
  ],
}));

vi.mock("../../rpc/serverState", () => ({
  useServerAvailableEditors: () => [],
  useServerConfig: () => ({ keybindingsEditable: false }),
  useServerKeybindings: () => state.keybindings,
  useServerKeybindingsConfigPath: () => state.configPath,
}));

import { KeybindingsSettingsSection } from "./KeybindingsSettingsSection";

describe("KeybindingsSettingsSection", () => {
  beforeEach(() => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
  });

  it("keeps older server bindings and advanced file access read-only", () => {
    const markup = renderToStaticMarkup(<KeybindingsSettingsSection />);

    expect(markup).toContain("This server does not support visual editing");
    expect(markup).toContain("Settings · Toggle");
    expect(markup).toContain("⌘,");
    expect(markup).toContain("/project/keybindings.json");
    expect(markup).toContain("Open file");
    expect(markup).not.toContain(">Record<");
    expect(markup).not.toContain("Reset all");
  });
});
