import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/core/settings.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/useSettings", () => ({
  useSettings: (selector?: (settings: typeof DEFAULT_UNIFIED_SETTINGS) => unknown) =>
    selector ? selector(DEFAULT_UNIFIED_SETTINGS) : DEFAULT_UNIFIED_SETTINGS,
  useUpdateSettings: () => ({ updateSettings: vi.fn() }),
}));

import { TerminalSettingsSection } from "./TerminalSettingsSection";

describe("terminal settings order", () => {
  it("groups the Terminal page into appearance, shell, command suggestions, running terminals, scrolling, paste and agent activity", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <TerminalSettingsSection />
      </QueryClientProvider>,
    );
    const sectionTitles = [...markup.matchAll(/<h2\b[^>]*>(.*?)<\/h2>/g)].map((match) => match[1]);
    const titles = [...markup.matchAll(/<h3\b[^>]*>(.*?)<\/h3>/g)].map((match) => match[1]);

    expect(sectionTitles).toEqual([
      "Appearance",
      "Shell",
      "Command suggestions",
      "Running terminals",
      "Scrolling",
      "Paste",
      "Agent activity",
    ]);
    expect(titles).toEqual([
      "Terminal font",
      "Terminal font size",
      "Terminal theme (dark appearance)",
      "Terminal theme (light appearance)",
      "Terminal ligatures",
      "Terminal inline images",
      "Predictive typing",
      "Terminal GPU rendering",
      "Default shell profile",
      "Command suggestions from history",
      "When your shell shows its own suggestions",
      "AI command suggestions",
      "Run terminals in the background host (preview)",
      "Keep terminals running after quitting",
      "Terminal scroll speed",
      "Terminal fast scroll speed",
      "Full-screen app scroll speed",
      "Largest pasted file",
      "Clipboard requests from terminal programs",
      "Detect when terminal agents finish",
      "GitHub Copilot CLI hooks",
      "OpenCode plugin",
      "Terminal agent hooks",
    ]);
    expect(markup).not.toContain("<details");
    expect(markup).not.toMatch(/<div\b[^>]*\bhidden=/);
  });
});
