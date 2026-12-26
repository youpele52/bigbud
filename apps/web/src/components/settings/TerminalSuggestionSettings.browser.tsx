import "../../index.css";

import { Toast } from "@base-ui/react/toast";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const mocks = vi.hoisted(() => ({
  settings: {
    terminalCommandHistorySuggestions: true,
    terminalCommandSuggestionsWithShellSuggestions: "shell" as "shell" | "fill-gaps",
    terminalCommandAiSuggestions: false,
    textGenerationModelSelection: null as { provider: string; model: string } | null,
  },
  updateSettings: vi.fn(),
  navigate: vi.fn(),
  clear: vi.fn(),
  apiReady: true,
}));
vi.mock("../../hooks/useSettings", () => ({
  useSettings: (select: (value: typeof mocks.settings) => unknown) => select(mocks.settings),
  useUpdateSettings: () => ({ updateSettings: mocks.updateSettings }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("../../rpc/serverState", () => ({
  useServerProviders: () => [
    { provider: "claudeAgent", models: [{ slug: "claude-haiku-4-5", name: "Claude Haiku 4.5" }] },
  ],
}));
vi.mock("../../rpc/nativeApi", () => ({
  readNativeApi: () =>
    mocks.apiReady ? { terminal: { commandHistoryClear: mocks.clear } } : undefined,
}));

import { terminalSuggestionHistory } from "../terminal/TerminalSuggestion.history";
import { toastManager } from "../ui/toast.manager";
import {
  AI_COMMAND_SUGGESTIONS_TITLE,
  CLEAR_COMMAND_HISTORY_TITLE,
  COMMAND_HISTORY_SUGGESTIONS_TITLE,
  TerminalSuggestionSettings,
  WITH_SHELL_SUGGESTIONS_TITLE,
} from "./TerminalSuggestionSettings";

function ToastStatus() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((toast) => (
    <output key={toast.id} data-testid="suggestion-toast" data-severity={toast.type}>
      {toast.title}
    </output>
  ));
}

const mount = () =>
  render(
    <Toast.Provider toastManager={toastManager} timeout={0}>
      <TerminalSuggestionSettings />
      <ToastStatus />
    </Toast.Provider>,
  );

beforeEach(() => {
  mocks.settings.terminalCommandHistorySuggestions = true;
  mocks.settings.terminalCommandSuggestionsWithShellSuggestions = "shell";
  mocks.settings.terminalCommandAiSuggestions = false;
  mocks.settings.textGenerationModelSelection = null;
  mocks.updateSettings.mockReset();
  mocks.navigate.mockReset();
  mocks.clear = vi.fn();
  mocks.apiReady = true;
});

it("turns history suggestions off through the server setting", async () => {
  const screen = await mount();
  try {
    const toggle = page.getByRole("switch", { name: COMMAND_HISTORY_SUGGESTIONS_TITLE });
    await expect.element(toggle).toBeChecked();
    await expect.element(page.getByText("is never sent anywhere.", { exact: false })).toBeVisible();
    await toggle.click();
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      terminalCommandHistorySuggestions: false,
    });
  } finally {
    await screen.unmount();
  }
});

it("lets bigbud fill gaps when the shell shows its own suggestions", async () => {
  const screen = await mount();
  try {
    const select = page.getByRole("combobox", { name: WITH_SHELL_SUGGESTIONS_TITLE });
    await expect.element(select).toHaveTextContent("Use the shell's (recommended)");
    await select.click();
    await page.getByRole("option", { name: "Show bigbud's when the shell has none" }).click();
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      terminalCommandSuggestionsWithShellSuggestions: "fill-gaps",
    });
  } finally {
    await screen.unmount();
  }
});

it("clears command history only after confirming and reports the count", async () => {
  mocks.clear.mockResolvedValue({ deleted: 42 });
  terminalSuggestionHistory.prepend("scope-settings", "git status");
  const screen = await mount();
  try {
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(terminalSuggestionHistory.match("scope-settings", "git s")).toBe("tatus");

    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await page.getByRole("button", { name: "Clear history" }).click();
    expect(mocks.clear).toHaveBeenCalledExactlyOnceWith();
    const toast = page.getByTestId("suggestion-toast");
    await expect.element(toast).toHaveTextContent("Cleared 42 commands");
    await expect.element(toast).toHaveAttribute("data-severity", "success");
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    // The window's cached suggestions are gone too.
    expect(terminalSuggestionHistory.match("scope-settings", "git s")).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it("says when the history was already empty and reports a failed clear as an error", async () => {
  mocks.clear.mockResolvedValueOnce({ deleted: 0 }).mockRejectedValueOnce(new Error("offline"));
  const screen = await mount();
  try {
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await page.getByRole("button", { name: "Clear history" }).click();
    await expect
      .element(page.getByText("Command history is already empty"))
      .toHaveAttribute("data-severity", "success");

    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await page.getByRole("button", { name: "Clear history" }).click();
    await expect
      .element(page.getByText("Could not clear command history"))
      .toHaveAttribute("data-severity", "error");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
  } finally {
    await screen.unmount();
  }
});

it("hides the clear row until the native API is ready", async () => {
  mocks.apiReady = false;
  const screen = await mount();
  try {
    await expect
      .element(page.getByRole("switch", { name: COMMAND_HISTORY_SUGGESTIONS_TITLE }))
      .toBeVisible();
    await expect.element(page.getByText(CLEAR_COMMAND_HISTORY_TITLE)).not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});

it("turns AI suggestions on for a served model and names it in the description", async () => {
  mocks.settings.textGenerationModelSelection = {
    provider: "claudeAgent",
    model: "claude-haiku-4-5",
  };
  const screen = await mount();
  try {
    const toggle = page.getByRole("switch", { name: AI_COMMAND_SUGGESTIONS_TITLE });
    await expect.element(toggle).not.toBeChecked();
    await expect.element(toggle).toBeEnabled();
    await expect
      .element(
        page.getByText("your last 5 commands to Claude Haiku 4.5, with secrets removed.", {
          exact: false,
        }),
      )
      .toBeVisible();
    await expect
      .element(page.getByText("Terminal output is never sent.", { exact: false }))
      .toBeVisible();
    await toggle.click();
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      terminalCommandAiSuggestions: true,
    });
    await expect.element(page.getByText("Uses Claude Haiku 4.5")).toBeVisible();
    await page.getByRole("button", { name: "Change model" }).click();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/ai",
      hash: "text-generation-model",
    });
  } finally {
    await screen.unmount();
  }
});

it("follows the recent chat model when no text generation model is set", async () => {
  mocks.settings.terminalCommandAiSuggestions = true;
  const screen = await mount();
  try {
    const toggle = page.getByRole("switch", { name: AI_COMMAND_SUGGESTIONS_TITLE });
    await expect.element(toggle).toBeEnabled();
    await expect.element(toggle).toBeChecked();
    await expect.element(page.getByText("Automatic", { exact: false })).toBeVisible();
    await expect
      .element(
        page.getByText("commands to the model most recently successful in a chat,", {
          exact: false,
        }),
      )
      .toBeVisible();
    await page.getByRole("button", { name: "Choose a model" }).click();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/settings/ai",
      hash: "text-generation-model",
    });
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});

it("uses the recent chat model when the set provider cannot suggest commands", async () => {
  mocks.settings.terminalCommandAiSuggestions = true;
  mocks.settings.textGenerationModelSelection = { provider: "opencodeV2", model: "big-pickle" };
  const screen = await mount();
  try {
    const toggle = page.getByRole("switch", { name: AI_COMMAND_SUGGESTIONS_TITLE });
    await expect.element(toggle).toBeEnabled();
    await expect.element(toggle).toBeChecked();
    await expect
      .element(page.getByText("Big Pickle can't do this, so the recent chat model is used"))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Choose a model" })).toBeVisible();
    await expect
      .element(
        page.getByText("commands to the model most recently successful in a chat,", {
          exact: false,
        }),
      )
      .toBeVisible();
  } finally {
    await screen.unmount();
  }
});
