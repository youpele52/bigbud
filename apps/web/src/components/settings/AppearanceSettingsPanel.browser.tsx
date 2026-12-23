import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { startAppIcon, iconUrls, defaultIcon } from "../../hooks/useAppIcon";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { SETTINGS_NAV_ITEMS } from "./SettingsSidebarNav.items";
it("places Appearance after General, saves a local choice and resets the icon and seasonal switch", async () => {
  expect(SETTINGS_NAV_ITEMS.slice(0, 2).map((item) => item.label)).toEqual([
    "General",
    "Appearance",
  ]);
  const favicon = document.createElement("link");
  favicon.rel = "icon";
  document.head.prepend(favicon);
  startAppIcon();
  const view = await render(<AppearanceSettingsPanel />);
  try {
    const theme = page.getByLabelText("Theme preference");
    await theme.click();
    await page.getByRole("option", { name: "Dark", exact: true }).click();
    await expect.element(theme).toHaveTextContent("Dark");
    await page.getByRole("button", { name: "Reset theme to default" }).click();
    await expect.element(theme).toHaveTextContent("System");
    for (const name of ["Peppermint", "Chrome", "Snowy"]) {
      await page.getByText(name, { exact: true }).click();
      const id = name.toLowerCase() as keyof typeof iconUrls;
      expect(favicon.getAttribute("href")).toBe(iconUrls[id]);
      expect(localStorage.getItem("bigbud:app-icon:v1")).toContain(id);
    }
    const toggle = page.getByRole("switch", { name: "Seasonal icon" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 24));
    await toggle.click();
    await expect.element(toggle).toBeChecked();
    await expect.element(page.getByRole("radio", { name: "Santa bud" })).toBeChecked();
    expect(favicon.getAttribute("href")).toBe(iconUrls.santa);
    await page.getByText("Snowy", { exact: true }).click();
    await expect.element(toggle).not.toBeChecked();
    expect(favicon.getAttribute("href")).toBe(iconUrls.snowy);
    await toggle.click();
    await page.getByRole("button", { name: "Reset app icon to default" }).click();
    await expect.element(toggle).not.toBeChecked();
    expect(favicon.getAttribute("href")).toBe(iconUrls[defaultIcon.icon]);
  } finally {
    vi.useRealTimers();
    favicon.remove();
    localStorage.removeItem("bigbud:app-icon:v1");
    await view.unmount();
  }
});

it.each(["onAppIcon", "getAppIcon"])("keeps startup usable when %s throws", async (method) => {
  const favicon = document.createElement("link");
  favicon.rel = "icon";
  document.head.prepend(favicon);
  vi.stubGlobal("desktopBridge", {
    getAppIcon: () => ({ icon: "gift", seasonal: false }),
    onAppIcon: vi.fn(),
    [method]: () => {
      throw new Error("preload disconnected");
    },
  });
  try {
    expect(() => startAppIcon()).not.toThrow();
    expect(favicon.getAttribute("href")).toBe(iconUrls[defaultIcon.icon]);
    const view = await render(<AppearanceSettingsPanel />);
    await expect.element(page.getByLabelText("Theme preference")).toBeVisible();
    await view.unmount();
  } finally {
    vi.unstubAllGlobals();
    favicon.remove();
  }
});

it("groups and resets time format and diff wrapping without desktop controls on web", async () => {
  const view = await render(<AppearanceSettingsPanel />);
  try {
    expect(
      Array.from(view.container.querySelectorAll("section"), (section) =>
        Array.from(section.querySelectorAll("h2, h3"), (heading) => heading.textContent),
      ),
    ).toEqual([
      ["Appearance", "Theme", "Time format"],
      ["App icon", "App icon", "Seasonal icon"],
      ["Code display", "Diff line wrapping"],
    ]);
    const time = page.getByLabelText("Timestamp format");
    await time.click();
    await page.getByRole("option", { name: "24-hour" }).click();
    await expect.element(time).toHaveTextContent("24-hour");
    await page.getByRole("button", { name: "Reset time format to default" }).click();
    await expect.element(time).toHaveTextContent("System default");
    const wrap = page.getByRole("switch", { name: "Wrap diff lines by default" });
    await wrap.click();
    await expect.element(wrap).toBeChecked();
    await page.getByRole("button", { name: "Reset diff line wrapping to default" }).click();
    await expect.element(wrap).not.toBeChecked();
  } finally {
    await view.unmount();
  }
});

it("keeps desktop floating assistant appearance independent of the app icon", async () => {
  const save = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopBridge", {
    setFloatingAssistantEnabled: vi.fn(),
    getFloatingAssistantCaller: async () => "logo",
    setFloatingAssistantCaller: save,
  });
  try {
    const view = await render(<AppearanceSettingsPanel />);
    const section = page
      .getByRole("heading", { name: "Floating assistant appearance" })
      .element()
      .closest("section")!;
    expect(section.querySelector("h2")?.textContent).toBe("Floating assistant");
    const radios = Array.from(section.querySelectorAll("label"));
    expect(radios.map((label) => label.textContent)).toEqual([
      "bigbud logo",
      "Matte black",
      "Chrome",
    ]);
    await expect.element(page.getByRole("radio", { name: "bigbud logo" })).toBeChecked();
    const icon = localStorage.getItem("bigbud:app-icon:v1");
    radios[2]!.click();
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith("chrome"));
    save.mockRejectedValueOnce(new Error("Disconnected"));
    await page.getByText("Matte black", { exact: true }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Could not save the floating assistant appearance.");
    await expect
      .element(page.getByRole("radiogroup").getByRole("radio", { name: "Chrome" }))
      .toBeChecked();
    expect(localStorage.getItem("bigbud:app-icon:v1")).toBe(icon);
    await view.unmount();
  } finally {
    vi.unstubAllGlobals();
  }
});
