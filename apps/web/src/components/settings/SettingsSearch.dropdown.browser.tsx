import "../../index.css";

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));

import { SettingsSearch } from "./SettingsSearch";

function SettingsSearchFixture({ initialQuery = "" }: { initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);

  return (
    <div className="flex items-start gap-8">
      <SettingsSearch query={query} onQueryChange={setQuery} />
      <div>
        <h2>Current settings</h2>
        <button type="button">Outside control</button>
      </div>
    </div>
  );
}

describe("Settings search dropdown", () => {
  beforeEach(() => {
    mocks.navigate.mockReset();
    mocks.navigate.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("keeps existing queries hidden until the search field is focused", async () => {
    await render(<SettingsSearchFixture initialQuery="brows" />);
    const input = page.getByRole("searchbox", { name: "Search settings" });

    await expect.element(input).toHaveValue("brows");
    await expect.element(input).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("settings-search-results")).toBeNull();

    await input.click();
    await expect
      .element(page.getByRole("button", { name: "Default agent browser Browser", exact: true }))
      .toBeVisible();
    await expect.element(input).toHaveAttribute("aria-expanded", "true");
  });

  it("opens Settings › Remote at the Remote backend section", async () => {
    await render(<SettingsSearchFixture />);
    await page.getByRole("searchbox", { name: "Search settings" }).fill("remote backend");
    await page.getByRole("button", { name: "Remote backend Remote", exact: true }).click();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/remote",
      replace: true,
      hash: "remote-backend",
    });
  });

  it.each([
    "Theme",
    "Window material",
    "App icon",
    "Seasonal icon",
    "Time format",
    "Diff line wrapping",
  ])("finds %s in Appearance", async (label) => {
    // Window material exists only in the macOS app.
    vi.stubGlobal("desktopBridge", { getSystemPermissions: vi.fn() });
    await render(<SettingsSearchFixture />);
    await page.getByRole("searchbox", { name: "Search settings" }).fill(label);
    await page.getByRole("button", { name: `${label} Appearance`, exact: true }).click();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/appearance",
      replace: true,
    });
  });

  it("finds floating assistant appearance on desktop independently of voice support", async () => {
    vi.stubGlobal("desktopBridge", {
      getFloatingAssistantCaller: vi.fn(),
      setFloatingAssistantCaller: vi.fn(),
    });
    await render(<SettingsSearchFixture />);
    await page.getByRole("searchbox", { name: "Search settings" }).fill("mascot");
    await page
      .getByRole("button", { name: "Floating assistant appearance AI", exact: true })
      .click();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/ai",
      replace: true,
    });
  });

  it("finds the browser tab limit under General settings", async () => {
    await render(<SettingsSearchFixture />);
    await page.getByRole("searchbox", { name: "Search settings" }).fill("maximum browser tabs");
    await page.getByRole("button", { name: "Maximum browser tabs Browser", exact: true }).click();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/general",
      replace: true,
    });
  });

  it("hides results on outside clicks without clearing the query, then reopens on focus", async () => {
    await render(<SettingsSearchFixture />);
    const input = page.getByRole("searchbox", { name: "Search settings" });
    await input.fill("brows");
    await expect
      .element(page.getByRole("button", { name: "Default agent browser Browser", exact: true }))
      .toBeVisible();

    await page.getByRole("heading", { name: "Current settings" }).click();
    await expect.element(input).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("settings-search-results")).toBeNull();
    await expect.element(input).toHaveValue("brows");
    expect(mocks.navigate).not.toHaveBeenCalled();

    await input.click();
    await expect
      .element(page.getByRole("button", { name: "Default agent browser Browser", exact: true }))
      .toBeVisible();
  });

  it("closes after clicking a result and reopens with the same query on refocus", async () => {
    await render(<SettingsSearchFixture />);
    const input = page.getByRole("searchbox", { name: "Search settings" });
    await input.fill("brows");
    await page.getByRole("button", { name: "Default agent browser Browser", exact: true }).click();

    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/general",
      replace: true,
    });
    await expect.element(input).toHaveAttribute("aria-expanded", "false");
    await expect.element(input).toHaveValue("brows");
    await expect.element(input).not.toHaveFocus();
    expect(document.getElementById("settings-search-results")).toBeNull();

    await input.click();
    await expect
      .element(page.getByRole("button", { name: "Default agent browser Browser", exact: true }))
      .toBeVisible();
  });

  it("closes after selecting the first result with Enter", async () => {
    await render(<SettingsSearchFixture />);
    const input = page.getByRole("searchbox", { name: "Search settings" });
    await input.fill("brows");
    await userEvent.keyboard("{Enter}");

    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/general",
      replace: true,
    });
    await expect.element(input).toHaveAttribute("aria-expanded", "false");
    await expect.element(input).toHaveValue("brows");
    await expect.element(input).not.toHaveFocus();
  });

  it("keeps results available while tabbing through them and closes when focus leaves", async () => {
    await render(<SettingsSearchFixture />);
    const input = page.getByRole("searchbox", { name: "Search settings" });
    await input.fill("brows");
    const results = document.getElementById("settings-search-results")!;
    expect(results.offsetHeight).toBeLessThanOrEqual(Math.ceil(window.innerHeight / 2));
    expect(getComputedStyle(results).overflowY).toBe("auto");
    await userEvent.tab();
    await expect
      .element(page.getByRole("button", { name: "Default search engine Browser", exact: true }))
      .toHaveFocus();
    await expect.element(input).toHaveAttribute("aria-expanded", "true");

    await page.getByRole("button", { name: "Outside control" }).click();
    await expect.element(input).toHaveAttribute("aria-expanded", "false");
    await expect.element(input).toHaveValue("brows");
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("preserves Escape behavior by clearing the query and blurring the field", async () => {
    await render(<SettingsSearchFixture />);
    const input = page.getByRole("searchbox", { name: "Search settings" });
    await input.fill("brows");
    await userEvent.keyboard("{Escape}");

    await expect.element(input).toHaveValue("");
    await expect.element(input).not.toHaveFocus();
    await expect.element(input).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById("settings-search-results")).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});
