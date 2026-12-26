import { describe, expect, it } from "vitest";

import {
  getSettingsSearchResults,
  matchesSettingsSearchTerms,
  normalizeSettingsSearchQuery,
} from "./SettingsSearch.logic";

describe("Settings search", () => {
  it("normalizes surrounding whitespace and casing", () => {
    expect(normalizeSettingsSearchQuery("  Terminal Font  ")).toBe("terminal font");
  });

  it("matches every query token across the available terms", () => {
    expect(matchesSettingsSearchTerms("terminal size", ["Terminal font size", "General"])).toBe(
      true,
    );
    expect(matchesSettingsSearchTerms("terminal browser", ["Terminal font size", "General"])).toBe(
      false,
    );
  });

  it("finds settings through their page and alias labels", () => {
    expect(getSettingsSearchResults("general")).not.toHaveLength(0);
    expect(getSettingsSearchResults("system default browser")).toContainEqual({
      label: "System default browser",
      section: "Browser",
      to: "/settings/general",
    });
  });

  it("returns every match before the search field applies its display limit", () => {
    expect(getSettingsSearchResults("ai").length).toBeGreaterThan(6);
  });

  it("finds every terminal control on the Terminal page", () => {
    expect(getSettingsSearchResults("terminal")).toEqual(
      [
        "Terminal",
        "Terminal font",
        "Terminal font size",
        "Default shell profile",
        "Command suggestions from history",
        "When your shell shows its own suggestions",
        "AI command suggestions",
        "Clear command history",
        "Terminal theme",
        "Terminal scroll speed",
        "Terminal fast scroll speed",
        "Full-screen app scroll speed",
        "Largest pasted file",
        "Clipboard requests from terminal programs",
        "Terminal ligatures",
        "Terminal inline images",
        "Predictive typing",
        "Terminal GPU rendering",
        "Detect when terminal agents finish",
        "Terminal agent hooks",
      ].map((label) => ({ label, section: "Terminal", to: "/settings/terminal" })),
    );
    expect(getSettingsSearchResults("terminal gpu")).toEqual([
      { label: "Terminal GPU rendering", section: "Terminal", to: "/settings/terminal" },
    ]);
  });

  it("finds the Remote backend section and deep-links to it on Settings › Remote", () => {
    expect(getSettingsSearchResults("remote backend")).toContainEqual({
      label: "Remote backend",
      section: "Remote",
      to: "/settings/remote",
      hash: "remote-backend",
    });
    expect(getSettingsSearchResults("set up remote backend")).toContainEqual(
      expect.objectContaining({ to: "/settings/remote", hash: "remote-backend" }),
    );
  });
});

it.each([
  ["Floating assistant appearance", "/settings/ai"],
  ["Enable floating assistant", "/settings/ai"],
  ["Floating chat model", "/settings/ai"],
])("routes %s only on desktop", (label, to) => {
  expect(getSettingsSearchResults(label)).toEqual([]);
  expect(getSettingsSearchResults(label, true)).toEqual([expect.objectContaining({ label, to })]);
});

it.each(["mascot", "floating assistant appearance", "matte black"])(
  "routes %s to the floating assistant appearance in AI settings",
  (query) => {
    expect(getSettingsSearchResults(query, true)).toContainEqual(
      expect.objectContaining({
        label: "Floating assistant appearance",
        section: "AI",
        to: "/settings/ai",
      }),
    );
  },
);

it.each(["window material", "macos permissions", "accessibility", "full disk access"])(
  "finds %s only in the macOS app",
  (query) => {
    expect(getSettingsSearchResults(query, true)).toEqual([]);
    expect(getSettingsSearchResults(query, true, true, true, true, true)).not.toEqual([]);
  },
);
