import "../../../../index.css";

import { useRef, useState } from "react";
import type { VoiceState } from "@bigbud/contracts/voice";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { cn } from "~/lib/utils";

import { useVoiceStore } from "../../../../stores/voice/voice.store";
import { ComposerAttachmentMenu } from "../../composer/ComposerAttachmentMenu";
import type { ComposerVoiceStatus } from "../../composer/ComposerListeningBar";
import { ComposerMicButton, type ComposerMicButtonHandle } from "../../composer/ComposerMicButton";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../../composer/ComposerPromptEditor";
import { composerSurfaceStyles } from "../../composer/ComposerSurface.styles";
import { ComposerVoiceFrame } from "../../composer/ComposerVoiceFrame";
import { useComposerVoiceTarget } from "../../composer/useComposerVoiceTarget";
import { composerMorphClassNames, useComposerCollapse } from "./ChatViewComposer.collapse";
import {
  ChatViewComposerCollapsedPill,
  ChatViewComposerExpandTarget,
} from "./ChatViewComposerCollapsedPill";

const command = vi.fn(async (_command: unknown) => undefined);
const readyVoiceState = {
  preferences: { enabled: true, paused: false, model: "model-en" },
  models: [
    { id: "model-en", installed: true },
    { id: "speech-detector", installed: true },
  ],
  microphone: "granted",
} as VoiceState;

function CollapseHarness() {
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const micRef = useRef<ComposerMicButtonHandle>(null);
  const target = useComposerVoiceTarget(editorRef, "collapse-test");
  const [draft, setDraft] = useState({ value: "", cursor: 0 });
  const [status, setStatus] = useState<ComposerVoiceStatus | null>(null);
  const collapse = useComposerCollapse(
    {
      prompt: draft.value,
      attachmentCount: 0,
      hasReplyTarget: false,
      shellMode: false,
      pendingApproval: false,
      planFollowUp: false,
      queuedPromptCount: 0,
      turnActive: false,
      sendBusy: false,
      voiceActive: status !== null,
      dragOver: false,
      menuOpen: false,
    },
    editorRef,
    formRef,
    "keep-height",
  );
  const collapsed = collapse.collapsed;
  const morph = composerMorphClassNames({ collapsed, idle: collapse.idle });
  // Bottom-anchored like the chat column, so any change in form height moves the sibling above.
  return (
    <div className="flex h-[480px] flex-col justify-end">
      <button type="button">Elsewhere</button>
      <div data-testid="sibling-above">What are you curious about?</div>
      <form
        ref={formRef}
        data-testid="composer-form"
        className={cn("w-96", morph.form)}
        onFocus={collapse.onFocus}
        onBlur={collapse.onBlur}
        onMouseDown={collapse.onMouseDown}
      >
        <ComposerVoiceFrame
          threadId="collapse-test"
          recording={status}
          preview={null}
          onFocusChange={target.onFocusChange}
          onStop={() => micRef.current?.stopRecording()}
          onCancel={() => micRef.current?.cancelRecording()}
          className={cn(composerSurfaceStyles.frame, morph.frame)}
        >
          <div
            data-testid="composer-surface"
            className={cn(
              composerSurfaceStyles.surface,
              composerSurfaceStyles.surfaceDefaultBorder,
              morph.surface,
            )}
          >
            <div ref={collapse.contentRef} className={morph.content}>
              <div
                className={cn(
                  composerSurfaceStyles.input.shell,
                  composerSurfaceStyles.input.withoutHeader,
                  morph.body,
                  morph.input,
                )}
              >
                <p data-testid="plain-text" className="pb-2 text-sm">
                  Approve running the build script?
                </p>
                <div className={morph.editor}>
                  <ComposerPromptEditor
                    ref={editorRef}
                    value={draft.value}
                    cursor={draft.cursor}
                    terminalContexts={[]}
                    disabled={false}
                    placeholder="What are we working on?"
                    onRemoveTerminalContext={vi.fn()}
                    onChange={(value, cursor) => setDraft({ value, cursor })}
                    onPaste={vi.fn()}
                    onFocusChange={target.onFocusChange}
                  />
                </div>
              </div>
              <div
                data-chat-composer-footer
                className={cn(composerSurfaceStyles.footer.shell, morph.footer)}
              >
                <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] items-center *:col-start-1 *:row-start-1">
                  <div
                    data-testid="footer-leading"
                    className={morph.footerLeading}
                    inert={collapsed}
                  >
                    <button type="button" className="h-7">
                      Model picker
                    </button>
                  </div>
                  {collapsed ? (
                    <ChatViewComposerCollapsedPill
                      provider="codex"
                      placeholder={collapse.idle ? "What are we working on?" : ""}
                    />
                  ) : null}
                </div>
                <div
                  data-testid="composer-actions"
                  data-pill-actions
                  className="flex gap-2"
                  inert={collapse.idle}
                >
                  <ComposerAttachmentMenu
                    onAttachFiles={vi.fn()}
                    onOpenReadDialog={vi.fn()}
                    onCallAgent={vi.fn()}
                    onUseSkill={vi.fn()}
                  />
                  <ComposerMicButton
                    ref={micRef}
                    owner={target.owner}
                    focusedRef={target.focusedRef}
                    readSnapshot={target.readSnapshot}
                    onInsertFinal={target.insertAtSnapshot}
                    onInsertHere={target.insertAtCurrentSelection}
                    onStatusChange={setStatus}
                  />
                </div>
              </div>
            </div>
            {collapse.idle ? <ChatViewComposerExpandTarget onExpand={collapse.expand} /> : null}
          </div>
        </ComposerVoiceFrame>
      </form>
      <div data-testid="sibling-below">Chats</div>
    </div>
  );
}

const expandButton = () =>
  page.getByRole("button", { name: "Expand composer", includeHidden: true });
const editor = () => page.getByTestId("composer-editor");
const footerLeading = () => page.getByTestId("footer-leading");
const rect = (testId: string) => page.getByTestId(testId).element().getBoundingClientRect();
const frameRect = () =>
  page.getByTestId("composer-surface").element().parentElement!.getBoundingClientRect();
const twoFrames = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
/** Waits for the pill or full composer to render at the reserved composer height. */
const settled = (collapsed: boolean) =>
  vi.waitFor(() => {
    const height = frameRect().height;
    if (collapsed) expect(height).toBe(56);
    else expect(height).toBe(rect("composer-form").height);
  });
const actionButton = (label: string) =>
  page.elementLocator(document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!);

describe("collapsed chat composer", () => {
  beforeEach(() => {
    command.mockClear();
    window.desktopBridge = {
      voice: {
        getState: vi.fn(async () => readyVoiceState),
        subscribe: vi.fn(() => () => undefined),
        command,
      },
    } as never;
    useVoiceStore.setState({ available: true, state: readyVoiceState, error: null });
  });

  afterEach(() => {
    delete window.desktopBridge;
    useVoiceStore.setState({ available: false, state: null, error: null });
  });

  it("shows only the provider logo, + and mic at the voice pill height by default", async () => {
    await render(<CollapseHarness />);
    await expect.element(expandButton()).toBeVisible();
    await expect.element(footerLeading()).toHaveAttribute("inert");
    expect(document.querySelector("[data-chat-composer-collapsed-provider] svg")).not.toBeNull();
    expect(document.querySelector("[data-chat-composer-collapsed-provider]")?.textContent).toBe(
      "What are we working on?",
    );
    const actions = page.getByTestId("composer-actions").element() as HTMLElement;
    expect(actions.inert).toBe(true);
    expect(
      Array.from(actions.querySelectorAll("button")).map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Add attachments, agents, or skills", "Set up or start bigbud voice"]);
    const frame = page.getByTestId("composer-surface").element().parentElement!;
    expect(frame.getBoundingClientRect().height).toBe(56);
  });

  it("keeps an editable single line in the pill even after blur", async () => {
    await render(<CollapseHarness />);
    await editor().click();
    await userEvent.keyboard("hello");
    await expect.element(editor()).toHaveFocus();
    await settled(true);
    await page.getByRole("button", { name: "Elsewhere" }).click();
    await expect.element(editor()).toMatchTextContent("hello");
    await expect.element(footerLeading()).toHaveAttribute("inert");
    await expect.element(expandButton()).not.toBeInTheDocument();
  });

  it("expands at the pill width and collapses after deletion or widening", async () => {
    await render(<CollapseHarness />);
    await editor().fill("W".repeat(20));
    await expect.element(footerLeading()).not.toHaveAttribute("inert");
    await twoFrames();
    await settled(false);
    const form = page.getByTestId("composer-form").element() as HTMLElement;
    form.style.width = "600px";
    await settled(true);
    form.style.width = "";
    await expect.element(footerLeading()).not.toHaveAttribute("inert");
    await editor().fill("short");
    await settled(true);
    await expect.element(editor()).toHaveFocus();
  });

  it("expands on Shift+Enter and collapses when the newline is removed", async () => {
    await render(<CollapseHarness />);
    await editor().click();
    await userEvent.keyboard("hi{Shift>}{Enter}{/Shift}");
    await expect.element(footerLeading()).not.toHaveAttribute("inert");
    await userEvent.keyboard("{Backspace}");
    await settled(true);
    await expect.element(editor()).toHaveFocus();
  });

  it("stays expanded when blank composer space is clicked", async () => {
    await render(<CollapseHarness />);
    await expandButton().click({ position: { x: 10, y: 10 } });
    await expect.element(editor()).toHaveFocus();
    const surface = page.getByTestId("composer-surface").element() as HTMLElement;
    await userEvent.click(surface, { position: { x: surface.clientWidth - 4, y: 4 } });
    await expect.element(editor()).toHaveFocus();
    await expect.element(footerLeading()).not.toHaveAttribute("inert");
  });

  it("keeps programmatic editor focus compact", async () => {
    await render(<CollapseHarness />);
    (document.querySelector('[data-testid="composer-editor"]') as HTMLElement).focus();
    await expect.element(footerLeading()).toHaveAttribute("inert");
  });

  it("only expands when + or the mic is clicked while collapsed", async () => {
    await render(<CollapseHarness />);
    await actionButton("Add attachments, agents, or skills").click({ force: true });
    await expect.element(footerLeading()).not.toHaveAttribute("inert");
    await expect.element(editor()).toHaveFocus();
    expect(document.querySelector('[role="menuitem"]')).toBeNull();

    await page.getByRole("button", { name: "Elsewhere" }).click();
    await expect.element(expandButton()).toBeVisible();
    await actionButton("Set up or start bigbud voice").click({ force: true });
    await expect.element(footerLeading()).not.toHaveAttribute("inert");
    expect(command).not.toHaveBeenCalledWith(expect.objectContaining({ type: "start" }));

    await page.getByRole("button", { name: "Set up or start bigbud voice" }).click();
    await vi.waitFor(() =>
      expect(command).toHaveBeenCalledWith(expect.objectContaining({ type: "start" })),
    );
  });

  it("reserves the expanded height so collapsing never shifts surrounding layout", async () => {
    await render(<CollapseHarness />);
    await settled(true);
    const collapsedAbove = rect("sibling-above").top;
    const collapsedBelow = rect("sibling-below").top;
    const pill = frameRect();
    expect(pill.height).toBe(56);

    await expandButton().click({ position: { x: 10, y: 10 } });
    await expect.element(editor()).toHaveFocus();
    await settled(false);
    const expanded = frameRect();
    expect(expanded.height).toBeGreaterThan(56);
    expect(rect("sibling-above").top).toBe(collapsedAbove);
    expect(rect("sibling-below").top).toBe(collapsedBelow);
    expect(pill.bottom).toBe(expanded.bottom);
    expect(pill.width).toBe(expanded.width);

    await page.getByRole("button", { name: "Elsewhere" }).click();
    await expect.element(expandButton()).toBeVisible();
    await settled(true);
    expect(rect("sibling-above").top).toBe(collapsedAbove);
    expect(rect("sibling-below").top).toBe(collapsedBelow);
  });

  it("ignores clicks on the reserved space above the pill without stealing focus", async () => {
    await render(<CollapseHarness />);
    const form = page.getByTestId("composer-form").element() as HTMLElement;
    expect(form.getBoundingClientRect().height).toBeGreaterThan(56);
    await page.getByRole("button", { name: "Elsewhere" }).click();
    await userEvent.click(form, { position: { x: 20, y: 4 } });
    await expect.element(page.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
    await expect.element(footerLeading()).toHaveAttribute("inert");
  });

  it("expands from a click near the top edge of the pill", async () => {
    await render(<CollapseHarness />);
    const surface = page.getByTestId("composer-surface").element() as HTMLElement;
    const pill = frameRect();
    const box = surface.getBoundingClientRect();
    await userEvent.click(surface, {
      position: { x: pill.width / 2, y: pill.top - box.top + 3 },
    });
    await expect.element(footerLeading()).not.toHaveAttribute("inert");
    await expect.element(editor()).toHaveFocus();
  });

  it("lets keyboard users expand the empty pill after focusing the editor", async () => {
    await render(<CollapseHarness />);
    await page.getByRole("button", { name: "Elsewhere" }).click();
    await userEvent.tab();
    await expect.element(editor()).toHaveFocus();
    await expect.element(footerLeading()).toHaveAttribute("inert");
    await userEvent.tab();
    await expect.element(page.getByRole("button", { name: "Expand composer" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(footerLeading()).not.toHaveAttribute("inert");
    await expect.element(editor()).toHaveFocus();
  });

  it("centres the footer row in the pill", async () => {
    await render(<CollapseHarness />);
    await settled(true);
    const pill = frameRect();
    const mic = document.querySelector('[aria-label="Set up or start bigbud voice"]')!;
    const micRect = mic.getBoundingClientRect();
    expect(micRect.top + micRect.height / 2).toBeCloseTo(pill.top + pill.height / 2, 0);
  });

  it("lets plain text inside the expanded composer be selected", async () => {
    await render(<CollapseHarness />);
    await expandButton().click({ position: { x: 10, y: 10 } });
    await expect.element(editor()).toHaveFocus();
    await userEvent.dblClick(page.getByTestId("plain-text"));
    expect(window.getSelection()?.toString().trim()).not.toBe("");
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    await expect.element(footerLeading()).not.toHaveAttribute("inert");

    await page.getByRole("button", { name: "Elsewhere" }).click();
    await expect.element(footerLeading()).toHaveAttribute("inert");
  });

  it("keeps the reserved height while the voice pill hides the surface", async () => {
    await render(<CollapseHarness />);
    await settled(true);
    const above = rect("sibling-above").top;
    const below = rect("sibling-below").top;
    const frame = page.getByTestId("composer-surface").element().parentElement!;
    frame.hidden = true;
    await twoFrames();
    expect(rect("sibling-above").top).toBe(above);
    expect(rect("sibling-below").top).toBe(below);
    frame.hidden = false;
    await twoFrames();
    expect(rect("sibling-above").top).toBe(above);
    expect(rect("sibling-below").top).toBe(below);
  });
});
