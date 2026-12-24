import "../../../index.css";
import type { ServerProvider, ServerProviderModel } from "@bigbud/contracts";
import { page, userEvent } from "vitest/browser";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { SESSION_MODEL_LOCKED_REASON } from "../../../models/provider/sessionModelLock.models";
import { ComposerFooterLeading } from "./ComposerFooterLeading";

const models: ServerProviderModel[] = [
  { slug: "proxy-alpha", name: "Proxy Alpha", isCustom: false, capabilities: null },
  { slug: "proxy-beta", name: "Proxy Beta", isCustom: false, capabilities: null },
];

const cliProxyStatus: ServerProvider = {
  provider: "cliProxy",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-28T10:00:00.000Z",
  initialProbeComplete: true,
  models,
  slashCommands: [],
  skills: [],
  sessionModelSwitch: "unsupported",
};

async function renderFooter(modelSelectionLocked: boolean) {
  const onModel = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const modelOptionsByProvider = {
    claudeAgent: [],
    cliProxy: models,
    codex: [],
    copilot: [],
    cursor: [],
    devin: [],
    antigravity: [],
    muse: [],
    opencode: [],
    opencodeV2: [],
    pi: [],
    ohMyPi: [],
  };
  const screen = await render(
    <ComposerFooterLeading
      selectedProvider="cliProxy"
      selectedModelForPickerWithCustomFallback="proxy-alpha"
      lockedProvider="cliProxy"
      modelSelectionLocked={modelSelectionLocked}
      providerStatuses={[cliProxyStatus]}
      modelOptionsByProvider={modelOptionsByProvider}
      composerProviderState={{}}
      hasThreadStarted
      planCardOpen={false}
      planCardLabel="Plan"
      interactionMode="default"
      runtimeMode="full-access"
      providerTraitsMenuContent={null}
      onOpenOrchestra={vi.fn()}
      onProviderModelSelect={onModel}
      onProviderUnlock={vi.fn()}
      onToggleInteractionMode={vi.fn()}
      onTogglePlanCard={vi.fn()}
      onRuntimeModeChange={vi.fn()}
    />,
    { container: host },
  );
  const cleanup = async () => {
    await screen.unmount();
    host.remove();
  };
  return { onModel, cleanup };
}

const trigger = () =>
  document.querySelector<HTMLButtonElement>("[data-chat-provider-model-picker]");

it("keeps a started pinned session's model visible but closed to changes", async () => {
  const { onModel, cleanup } = await renderFooter(true);
  try {
    const button = trigger();
    expect(button).not.toBeNull();
    expect(button!.disabled).toBe(true);
    expect(button!.textContent).toContain("Proxy Alpha");
    expect(button!.dataset.modelSelectionLocked).toBe("true");
    const describedBy = button!.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy!)?.textContent).toBe(SESSION_MODEL_LOCKED_REASON);
    expect(button!.closest(`[title="${SESSION_MODEL_LOCKED_REASON}"]`)).not.toBeNull();

    button!.focus();
    await userEvent.keyboard("{Enter}");
    button!.click();
    await expect.element(page.getByText("Proxy Beta")).not.toBeInTheDocument();
    expect(onModel).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it("still lets an unlocked session open the model list and choose a model", async () => {
  const { onModel, cleanup } = await renderFooter(false);
  try {
    const button = trigger();
    expect(button!.disabled).toBe(false);
    expect(button!.hasAttribute("aria-describedby")).toBe(false);
    await page.elementLocator(button!).click();
    await page.getByText("Proxy Beta").click();
    expect(onModel).toHaveBeenCalledWith("cliProxy", "proxy-beta", undefined);
  } finally {
    await cleanup();
  }
});
