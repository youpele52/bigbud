import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { saveIcon, defaultIcon } from "../../hooks/useAppIcon";
import { useSettingsRestore } from "./useSettingsRestore";
const mocks = vi.hoisted(() => ({ reset: vi.fn(), restored: vi.fn(), toast: vi.fn() }));
vi.mock("../ui/toast.manager", () => ({ toastManager: { add: mocks.toast } }));
vi.mock("../../hooks/useSettings", async () => {
  const { DEFAULT_UNIFIED_SETTINGS } = await import("@bigbud/contracts/settings");
  return {
    useSettings: () => DEFAULT_UNIFIED_SETTINGS,
    useUpdateSettings: () => ({ resetSettings: mocks.reset }),
  };
});
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () => ({ dialogs: { confirm: async () => true } }),
  ensureNativeApi: vi.fn(),
}));
function Restore() {
  const { restoreDefaults } = useSettingsRestore(mocks.restored);
  return <button onClick={() => void restoreDefaults()}>Restore defaults</button>;
}
it("waits for desktop persistence and reports partial failure outside Appearance", async () => {
  await saveIcon({ icon: "gift", seasonal: true });
  let rejectSave!: (reason: Error) => void;
  const saving = new Promise<boolean>((_, reject) => {
    rejectSave = reject;
  });
  const setAppIcon = vi.fn(() => saving);
  vi.stubGlobal("desktopBridge", { setAppIcon });
  const view = await render(<Restore />);
  try {
    await page.getByRole("button", { name: "Restore defaults" }).click();
    expect(setAppIcon).toHaveBeenCalledWith(defaultIcon);
    expect(mocks.reset).not.toHaveBeenCalled();
    rejectSave(new Error("disk full"));
    await vi.waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", title: "Could not restore the app icon" }),
      ),
    );
    expect(mocks.reset).toHaveBeenCalledOnce();
    expect(mocks.restored).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    await view.unmount();
    await saveIcon(defaultIcon);
    localStorage.removeItem("bigbud:app-icon:v1");
  }
});
