import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockSettings = vi.hoisted(() => ({
  delegatedThreadModelChoice: "agent" as "agent" | "parent",
  workspaceFallbackThreads: true,
}));

vi.mock("../../hooks/useSettings", () => ({
  useSettings: (select: (settings: typeof mockSettings) => unknown) => select(mockSettings),
  useUpdateSettings: () => ({ updateSettings: vi.fn() }),
}));

import { DelegatedThreadsSettingsSection } from "./DelegatedThreadsSettingsSection";
import { SETTINGS_SEARCH_ITEMS } from "./SettingsSidebarNav.items";

describe("DelegatedThreadsSettingsSection", () => {
  beforeEach(() => {
    mockSettings.delegatedThreadModelChoice = "agent";
    mockSettings.workspaceFallbackThreads = true;
  });

  it("defaults to letting agents choose, with no reset action", () => {
    const markup = renderToStaticMarkup(<DelegatedThreadsSettingsSection />);
    expect(markup).toContain("Let agents choose models for delegated threads");
    expect(markup).toContain('aria-checked="true"');
    expect(markup).not.toMatch(/reset delegated thread model choice/i);
  });

  it("shows the parent-model setting as off with a reset action", () => {
    mockSettings.delegatedThreadModelChoice = "parent";
    const markup = renderToStaticMarkup(<DelegatedThreadsSettingsSection />);
    expect(markup).toContain('aria-checked="false"');
    expect(markup).toMatch(/reset delegated thread model choice/i);
  });

  it("shows project fallback threads on by default and resettable when off", () => {
    expect(renderToStaticMarkup(<DelegatedThreadsSettingsSection />)).not.toMatch(
      /reset project fallback threads/i,
    );
    mockSettings.workspaceFallbackThreads = false;
    const markup = renderToStaticMarkup(<DelegatedThreadsSettingsSection />);
    expect(markup).toContain("Start threads in projects this thread cannot reach");
    expect(markup).toMatch(/reset project fallback threads/i);
  });

  it("is reachable from settings search", () => {
    expect(SETTINGS_SEARCH_ITEMS).toEqual(
      expect.arrayContaining([
        {
          label: "Let agents choose models for delegated threads",
          section: "AI",
          to: "/settings/ai",
        },
        {
          label: "Start threads in projects this thread cannot reach",
          section: "AI",
          to: "/settings/ai",
        },
      ]),
    );
  });
});
