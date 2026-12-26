import {
  DEFAULT_UNIFIED_SETTINGS,
  TERMINAL_FONT_FAMILIES,
  TERMINAL_FONT_SIZES,
  type UnifiedSettings,
} from "@bigbud/contracts/settings";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  settings: {} as UnifiedSettings,
  updateSettings: vi.fn(),
}));

vi.mock("../../hooks/useSettings", () => ({
  useSettings: (selector?: (settings: UnifiedSettings) => unknown) =>
    selector ? selector(mock.settings) : mock.settings,
  useUpdateSettings: () => ({ updateSettings: mock.updateSettings }),
  persistServerSettings: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useLocation: () => ({ hash: "" }),
  useNavigate: () => vi.fn(),
}));

import { BrowserSettingsSection } from "./BrowserSettingsSection";
import { GeneralSettingsPanel } from "./GeneralSettingsPanel";
import { TerminalSettingsPanel } from "./TerminalSettingsPanel";
import { TerminalSettingsSection } from "./TerminalSettingsSection";

type SettingRow = ReactElement<{
  title: string;
  resetAction: ReactElement<{ onClick: () => void }> | null;
  control: ReactElement<{
    value: string;
    onValueChange: (value: string) => void;
  }>;
}>;

/** The rows of the Terminal page's first (Appearance) section. */
function appearanceRows(): SettingRow[] {
  const sections = TerminalSettingsSection().props.children as ReactElement<{
    children: SettingRow[];
  }>[];
  return sections[0]!.props.children;
}

function sectionsOf(html: string) {
  return [...html.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/g)].map(([section]) => ({
    markup: section,
    title: section.match(/<h2\b[^>]*>(.*?)<\/h2>/)?.[1],
    rows: [...section.matchAll(/<h3\b[^>]*>(.*?)<\/h3>/g)].map((match) => match[1]),
  }));
}

describe("GeneralSettingsPanel terminal group", () => {
  beforeEach(() => {
    mock.settings = { ...DEFAULT_UNIFIED_SETTINGS };
    mock.updateSettings.mockClear();
  });

  it("keeps General free of terminal settings, which live on their own page", () => {
    const markup = renderToStaticMarkup(<GeneralSettingsPanel />);
    const terminalMarkup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <TerminalSettingsPanel />
      </QueryClientProvider>,
    );
    const sections = sectionsOf(markup);
    const terminalSections = sectionsOf(terminalMarkup);

    expect(sections.map(({ title }) => title)).toEqual([
      "General",
      "Threads",
      "Inyosira",
      expect.stringContaining("Search"),
      "Browser",
      expect.stringContaining("Learning projects"),
    ]);
    expect(terminalSections.map(({ title }) => title)).toEqual([
      "Appearance",
      "Shell",
      "Command suggestions",
      "Running terminals",
      "Scrolling",
      "Paste",
      "Agent activity",
    ]);
    expect(sections[0]?.rows).toEqual(["What should bigbud call you?", "Open web links in bigbud"]);
    expect(sections[2]?.rows).toEqual([
      "Keep Present focused",
      "Present target",
      "Protection after activity",
      "Move idle threads out of Present",
      "Idle timeout",
      "Move idle threads to",
      "Move older threads to Done",
      "Older than",
    ]);
    expect(terminalSections.map(({ rows }) => rows)).toEqual([
      [
        "Terminal font",
        "Terminal font size",
        "Terminal theme (dark appearance)",
        "Terminal theme (light appearance)",
        "Terminal ligatures",
        "Terminal inline images",
        "Predictive typing",
        "Terminal GPU rendering",
      ],
      ["Default shell profile"],
      [
        "Command suggestions from history",
        "When your shell shows its own suggestions",
        "AI command suggestions",
      ],
      ["Run terminals in the background host (preview)", "Keep terminals running after quitting"],
      ["Terminal scroll speed", "Terminal fast scroll speed", "Full-screen app scroll speed"],
      ["Largest pasted file", "Clipboard requests from terminal programs"],
      [
        "Detect when terminal agents finish",
        "GitHub Copilot CLI hooks",
        "OpenCode plugin",
        "Terminal agent hooks",
      ],
    ]);
    const sectionClasses = sections.map(
      ({ markup: section }) => section.match(/^<section class="([^"]+)"/)?.[1],
    );
    const cardClasses = sections.map(
      ({ markup: section }) => section.match(/<div class="([^"]*rounded-2xl[^"]*)"/)?.[1],
    );
    expect(sectionClasses[2]).toBe(sectionClasses[1]);
    expect(cardClasses[2]).toBeTruthy();
    expect(cardClasses[2]).toBe(cardClasses[1]);
    expect(markup).toContain('aria-label="What should bigbud call you?"');
    expect(markup).not.toContain('aria-label="Terminal font family"');
    expect(terminalMarkup).toContain('aria-label="Terminal font family"');
    expect(terminalMarkup).toContain('aria-label="Terminal font size"');
    expect(terminalMarkup).toContain('aria-label="Terminal GPU rendering"');
    expect(terminalMarkup).toContain("JetBrains Mono Nerd Font Mono");
    expect(mock.updateSettings).not.toHaveBeenCalled();
  });

  it("shows the browser tab limit alongside the existing Browser settings in General", () => {
    const markup = renderToStaticMarkup(<GeneralSettingsPanel />);
    const browserSection = sectionsOf(markup).find(({ title }) => title === "Browser");
    expect(browserSection?.rows).toEqual([
      "Default agent browser",
      "Default search engine",
      "Maximum browser tabs",
    ]);
  });

  it("saves valid search engines and resets to DuckDuckGo", () => {
    const row = (BrowserSettingsSection().props.children as SettingRow[])[1]!;
    expect(row.props.control.props.value).toBe("duckduckgo");
    expect(row.props.resetAction).toBeNull();
    for (const engine of ["duckduckgo", "google", "brave", "bing", "startpage"]) {
      row.props.control.props.onValueChange(engine);
      expect(mock.updateSettings).toHaveBeenLastCalledWith({ browserSearchEngine: engine });
    }
    mock.updateSettings.mockClear();
    row.props.control.props.onValueChange("invalid");
    expect(mock.updateSettings).not.toHaveBeenCalled();
    mock.settings = { ...mock.settings, browserSearchEngine: "google" };
    const changedRow = (BrowserSettingsSection().props.children as SettingRow[])[1]!;
    changedRow.props.resetAction!.props.onClick();
    expect(mock.updateSettings).toHaveBeenLastCalledWith({ browserSearchEngine: "duckduckgo" });
  });

  it("saves valid browser tab limits as numbers and resets to five", () => {
    const row = (BrowserSettingsSection().props.children as SettingRow[])[2]!;
    expect(row.props.control.props.value).toBe("5");
    expect(row.props.resetAction).toBeNull();
    for (const value of ["3", "20"]) {
      row.props.control.props.onValueChange(value);
      expect(mock.updateSettings).toHaveBeenLastCalledWith({ browserTabLimit: Number(value) });
    }
    mock.updateSettings.mockClear();
    for (const value of ["", "2", "5.5", "21"]) row.props.control.props.onValueChange(value);
    expect(mock.updateSettings).not.toHaveBeenCalled();
    mock.settings = { ...mock.settings, browserTabLimit: 20 };
    const changedRow = (BrowserSettingsSection().props.children as SettingRow[])[2]!;
    changedRow.props.resetAction!.props.onClick();
    expect(mock.updateSettings).toHaveBeenLastCalledWith({ browserTabLimit: 5 });
  });

  it("keeps the font defaults, accepted options, validation, and reset behavior", () => {
    const [font, size] = appearanceRows();
    expect(font!.props.resetAction).toBeNull();
    expect(size!.props.resetAction).toBeNull();
    expect(font!.props.control.props.value).toBe(DEFAULT_UNIFIED_SETTINGS.terminalFontFamily);
    expect(size!.props.control.props.value).toBe(String(DEFAULT_UNIFIED_SETTINGS.terminalFontSize));

    for (const value of TERMINAL_FONT_FAMILIES) {
      font!.props.control.props.onValueChange(value);
      expect(mock.updateSettings).toHaveBeenLastCalledWith({ terminalFontFamily: value });
    }
    for (const value of TERMINAL_FONT_SIZES) {
      size!.props.control.props.onValueChange(String(value));
      expect(mock.updateSettings).toHaveBeenLastCalledWith({ terminalFontSize: value });
    }
    mock.updateSettings.mockClear();
    font!.props.control.props.onValueChange("invalid font");
    for (const value of ["invalid", "12.5", "-1", "1000"]) {
      size!.props.control.props.onValueChange(value);
    }
    expect(mock.updateSettings).not.toHaveBeenCalled();

    mock.settings = {
      ...mock.settings,
      terminalFontFamily: TERMINAL_FONT_FAMILIES[1],
      terminalFontSize: TERMINAL_FONT_SIZES.find(
        (value) => value !== DEFAULT_UNIFIED_SETTINGS.terminalFontSize,
      )!,
    };
    const [changedFont, changedSize] = appearanceRows();
    expect(changedFont!.props.control.props.value).toBe(mock.settings.terminalFontFamily);
    expect(changedSize!.props.control.props.value).toBe(String(mock.settings.terminalFontSize));
    expect(mock.updateSettings).not.toHaveBeenCalled();
    changedFont!.props.resetAction!.props.onClick();
    expect(mock.updateSettings).toHaveBeenLastCalledWith({
      terminalFontFamily: DEFAULT_UNIFIED_SETTINGS.terminalFontFamily,
    });
    changedSize!.props.resetAction!.props.onClick();
    expect(mock.updateSettings).toHaveBeenLastCalledWith({
      terminalFontSize: DEFAULT_UNIFIED_SETTINGS.terminalFontSize,
    });
  });
});
