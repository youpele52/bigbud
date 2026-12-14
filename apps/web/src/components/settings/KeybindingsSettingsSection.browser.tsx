import "../../index.css";

import type { KeybindingRule } from "@bigbud/contracts/server/keybindings.ts";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  getEditable: vi.fn(),
  edit: vi.fn(),
  confirm: vi.fn(),
  canEdit: true,
  configRevision: 7,
  configPath: "/tmp/keybindings.json",
}));

vi.mock("../../rpc/nativeApi", () => ({
  ensureNativeApi: () => ({
    server: {
      getEditableKeybindings: mocks.getEditable,
      editKeybindings: mocks.edit,
    },
    dialogs: { confirm: mocks.confirm },
  }),
}));

vi.mock("../../rpc/serverState", () => ({
  useServerAvailableEditors: () => [],
  useServerConfig: () => ({
    keybindingsEditable: mocks.canEdit,
    keybindingsRevision: mocks.configRevision,
  }),
  useServerKeybindings: () => [],
  useServerKeybindingsConfigPath: () => mocks.configPath,
}));

import { KeybindingsSettingsSection } from "./KeybindingsSettingsSection";

const sourceRules: readonly KeybindingRule[] = [
  { key: "mod+j", command: "terminal.toggle", when: "!terminalFocus" },
  { key: "mod+k", command: "terminal.toggle", when: "terminalFocus" },
];
const snapshot = {
  revision: "source-revision-1",
  rules: sourceRules,
  defaults: [
    { key: "mod+j", command: "terminal.toggle", when: "!terminalFocus" },
    { key: "mod+j", command: "terminal.toggle", when: "terminalFocus" },
  ] satisfies readonly KeybindingRule[],
};

afterEach(() => {
  vi.clearAllMocks();
  mocks.canEdit = true;
  mocks.configRevision = 7;
  mocks.configPath = "/tmp/keybindings.json";
  delete (window as Window & { desktopBridge?: unknown }).desktopBridge;
  document.body.innerHTML = "";
});

beforeEach(() => {
  mocks.canEdit = true;
  mocks.configRevision = 7;
  mocks.getEditable.mockResolvedValue(snapshot);
  mocks.edit.mockRejectedValue(
    new Error("keybindings source changed during edit; reload before saving"),
  );
  mocks.confirm.mockResolvedValue(true);
});

it("cancels recording when the server keybindings revision changes", async () => {
  const command = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { voice: { command } },
  });
  const screen = await render(<KeybindingsSettingsSection />);
  try {
    await expect.element(page.getByText("Terminal · Toggle").first()).toBeVisible();
    await page.getByRole("button", { name: "Record" }).first().click();
    expect(command).toHaveBeenCalledWith({ type: "shortcut-recording", active: true });
    expect(document.querySelector("[data-keybinding-recorder]")).not.toBeNull();

    mocks.configRevision = 8;
    await screen.rerender(<KeybindingsSettingsSection />);
    await expect
      .element(page.getByRole("status").filter({ hasText: "Keybindings changed" }))
      .toBeInTheDocument();
    expect(command).toHaveBeenCalledWith({ type: "shortcut-recording", active: false });
    expect(document.querySelector("[data-keybinding-recorder]")).toBeNull();

    const keydown = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    window.dispatchEvent(keydown);
    expect(keydown.defaultPrevented).toBe(false);
    expect(mocks.edit).not.toHaveBeenCalled();
    await expect
      .element(page.getByRole("status").filter({ hasText: "Keybindings changed" }))
      .toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});

it("does not let a stale save rejection supersede a newer revision reload", async () => {
  let rejectEdit!: (cause: Error) => void;
  mocks.getEditable
    .mockReset()
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce({ ...snapshot, revision: "source-revision-2" });
  mocks.edit.mockImplementation(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejectEdit = reject;
      }),
  );
  const screen = await render(<KeybindingsSettingsSection />);
  try {
    await expect.element(page.getByText("Terminal · Toggle").first()).toBeVisible();
    await page.getByRole("button", { name: "Record" }).first().click();
    await userEvent.keyboard("{Control>}{Shift>}k{/Shift}{/Control}");
    expect(mocks.edit).toHaveBeenCalledExactlyOnceWith({
      revision: "source-revision-1",
      rules: [
        { key: "ctrl+shift+k", command: "terminal.toggle", when: "!terminalFocus" },
        sourceRules[1],
      ],
    });

    mocks.configRevision = 8;
    await screen.rerender(<KeybindingsSettingsSection />);
    expect(mocks.getEditable).toHaveBeenCalledTimes(2);

    rejectEdit(new Error("keybindings source changed during edit; reload before saving"));
    await expect
      .element(page.getByRole("status").filter({ hasText: "Changes apply immediately" }))
      .toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Record" }).first()).toBeEnabled();
    expect(mocks.getEditable).toHaveBeenCalledTimes(2);
  } finally {
    await screen.unmount();
  }
});

it("records a conditional rule, preserves its sibling, and reloads after a stale save", async () => {
  const screen = await render(<KeybindingsSettingsSection />);
  try {
    await expect.element(page.getByText("Terminal · Toggle").first()).toBeVisible();
    const record = page.getByRole("button", { name: "Record" }).first();
    await record.click();
    expect(document.querySelector("[data-keybinding-recorder]")).not.toBeNull();
    await userEvent.keyboard("{Control>}{Shift>}k{/Shift}{/Control}");

    expect(mocks.edit).toHaveBeenCalledExactlyOnceWith({
      revision: "source-revision-1",
      rules: [
        { key: "ctrl+shift+k", command: "terminal.toggle", when: "!terminalFocus" },
        sourceRules[1],
      ],
    });
    await expect
      .element(page.getByRole("status").filter({ hasText: "source changed during edit" }))
      .toBeInTheDocument();
    expect(mocks.getEditable).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-keybinding-recorder]")).toBeNull();
  } finally {
    await screen.unmount();
  }
});
