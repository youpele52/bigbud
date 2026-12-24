import "../../index.css";

import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { FloatingAssistantSettingsSection } from "./FloatingAssistantSettingsSection";

it("shows the floating assistant appearance after the floating chat model", async () => {
  const save = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopBridge", {
    getFloatingAssistantEnabled: async () => true,
    setFloatingAssistantEnabled: vi.fn(),
    getFloatingAssistantCaller: async () => "logo",
    setFloatingAssistantCaller: save,
  });
  try {
    const view = await render(
      <AppAtomRegistryProvider>
        <FloatingAssistantSettingsSection />
      </AppAtomRegistryProvider>,
    );
    const section = page
      .getByRole("heading", { name: "Floating assistant appearance" })
      .element()
      .closest("section")!;
    expect(section.querySelector("h2")?.textContent).toBe("Floating assistant");
    expect(Array.from(section.querySelectorAll("h3"), (heading) => heading.textContent)).toEqual([
      "Enable floating assistant",
      "Floating chat model",
      "Floating assistant appearance",
    ]);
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
