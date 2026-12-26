import { afterEach, describe, expect, it } from "vitest";
import {
  readLastSettingsPath,
  readSettingsScroll,
  rememberSettingsPath,
  rememberSettingsScroll,
  resetSettingsLastLocation,
  stepSettingsVisit,
  useSettingsVisits,
} from "./settingsLastLocation";

describe("settings last location", () => {
  afterEach(() => resetSettingsLastLocation());

  it("opens General until another page is visited, then returns to that page", () => {
    expect(readLastSettingsPath()).toBe("/settings/general");
    rememberSettingsPath("/settings/terminal");
    expect(readLastSettingsPath()).toBe("/settings/terminal");
  });

  it("remembers Appearance and its scroll position", () => {
    rememberSettingsPath("/settings/appearance");
    rememberSettingsScroll("/settings/appearance", 72);
    expect(readLastSettingsPath()).toBe("/settings/appearance");
    expect(readSettingsScroll(readLastSettingsPath())).toBe(72);
  });

  it("ignores paths that are not Settings pages", () => {
    rememberSettingsPath("/settings/remote");
    rememberSettingsPath("/settings");
    rememberSettingsPath("/chat/abc");
    expect(readLastSettingsPath()).toBe("/settings/remote");
  });

  it("remembers each page's scroll offset separately", () => {
    rememberSettingsScroll("/settings/terminal", 812.6);
    rememberSettingsScroll("/settings/general", -5);
    expect(readSettingsScroll("/settings/terminal")).toBe(813);
    expect(readSettingsScroll("/settings/general")).toBe(0);
    expect(readSettingsScroll("/settings/ai")).toBe(0);
    rememberSettingsScroll("/elsewhere", 100);
    expect(readSettingsScroll("/elsewhere")).toBe(0);
  });
});

describe("settings visit history", () => {
  afterEach(() => resetSettingsLastLocation());

  const visit = (...paths: string[]) => paths.forEach(rememberSettingsPath);
  const step = (direction: -1 | 1) => {
    const path = stepSettingsVisit(direction);
    if (path) rememberSettingsPath(path);
    return path;
  };

  it("goes back and forward through visited pages, stopping at each end", () => {
    visit("/settings/general", "/settings/voice", "/settings/ai");
    expect(step(1)).toBeUndefined();
    expect(step(-1)).toBe("/settings/voice");
    expect(step(-1)).toBe("/settings/general");
    expect(step(-1)).toBeUndefined();
    expect(step(1)).toBe("/settings/voice");
    expect(readLastSettingsPath()).toBe("/settings/voice");
  });

  it("drops the pages ahead when a new page is opened after going back", () => {
    visit("/settings/general", "/settings/voice");
    step(-1);
    visit("/settings/ai");
    expect(step(1)).toBeUndefined();
    expect(step(-1)).toBe("/settings/general");
  });

  it("does not record reopening the same page", () => {
    visit("/settings/general", "/settings/voice", "/settings/voice");
    expect(useSettingsVisits.getState().visits).toHaveLength(2);
  });

  it("moves one page when a button is clicked twice before the page opens", () => {
    visit("/settings/general", "/settings/voice", "/settings/ai");
    expect(stepSettingsVisit(-1)).toBe("/settings/voice");
    expect(stepSettingsVisit(-1)).toBe("/settings/voice");
    visit("/settings/voice");
    expect(useSettingsVisits.getState()).toMatchObject({ index: 1 });
    expect(step(1)).toBe("/settings/ai");
  });

  it("keeps the most recent pages when the history is long", () => {
    for (let i = 0; i < 40; i++) visit("/settings/general", "/settings/voice");
    expect(useSettingsVisits.getState().visits).toHaveLength(50);
    expect(readLastSettingsPath()).toBe("/settings/voice");
  });
});
