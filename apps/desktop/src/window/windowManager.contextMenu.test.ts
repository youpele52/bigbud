import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow, MenuItemConstructorOptions } from "electron";

import { desktopIpcChannels } from "../main.channels";
import {
  bindEditContextMenu,
  MARKDOWN_FORMAT_TARGET_TIMEOUT_MS,
} from "./windowManager.contextMenu";

const { buildFromTemplate, popup } = vi.hoisted(() => {
  const popup = vi.fn();
  return { popup, buildFromTemplate: vi.fn((_template: unknown) => ({ popup })) };
});
vi.mock("electron", () => ({ Menu: { buildFromTemplate } }));

const mainFrame = {};
const params = {
  isEditable: true,
  frame: mainFrame,
  misspelledWord: "wrod",
  dictionarySuggestions: ["word"],
  editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
};

function setup() {
  let openContextMenu: ((event: unknown, params: unknown) => void) | undefined;
  let reply: ((event: unknown, requestId: unknown, target: unknown) => void) | undefined;
  const send = vi.fn();
  const window = {
    isDestroyed: vi.fn(() => false),
    webContents: {
      mainFrame,
      send,
      replaceMisspelling: vi.fn(),
      on: (_event: string, handler: NonNullable<typeof openContextMenu>) =>
        (openContextMenu = handler),
      ipc: { on: (_channel: string, handler: NonNullable<typeof reply>) => (reply = handler) },
    },
  };
  bindEditContextMenu(window as unknown as BrowserWindow);
  return {
    send,
    window,
    rightClick: (overrides = {}) =>
      openContextMenu?.({ preventDefault: vi.fn() }, { ...params, ...overrides }),
    reply: (target: unknown, requestId: unknown = send.mock.lastCall?.[1], frame = mainFrame) =>
      reply?.({ senderFrame: frame }, requestId, target),
  };
}

const template = () => buildFromTemplate.mock.lastCall?.[0] as MenuItemConstructorOptions[];
const labels = () => template().flatMap((item) => item.label ?? item.role ?? []);
const EDIT_LABELS = ["word", "cut", "copy", "paste", "Select all"];

describe("bindEditContextMenu", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it("adds formatting below spelling and editing in a Markdown editor", () => {
    const { reply, rightClick, send } = setup();
    rightClick();
    expect(popup).not.toHaveBeenCalled();
    reply({ disabled: [] });
    expect(labels()).toEqual([
      ...EDIT_LABELS,
      "Bold",
      "Italic",
      "Inline code",
      "Bulleted list",
      "Numbered list",
      "Heading",
    ]);
    const heading = template().at(-1)?.submenu as MenuItemConstructorOptions[];
    expect(heading).toHaveLength(6);
    heading[1]?.click?.({} as never, undefined, {} as never);
    expect(send).toHaveBeenLastCalledWith(desktopIpcChannels.markdownFormatApply, "heading-2");
    vi.runAllTimers();
    expect(popup).toHaveBeenCalledOnce();
  });

  it("offers the longer menu in a document", () => {
    const { reply, rightClick, send } = setup();
    rightClick();
    reply({ disabled: ["link"], document: { taskToggle: "untick", canAnnotate: true } });
    expect(labels()).toEqual([
      ...EDIT_LABELS,
      "Annotate selection",
      "Bold",
      "Italic",
      "Strikethrough",
      "Inline code",
      "Link",
      "Clear formatting",
      "Heading",
      "Bulleted list",
      "Numbered list",
      "Checklist",
      "Untick",
      "Quote",
      "Code block",
      "Insert",
    ]);
    expect(template().find((item) => item.label === "Link")?.enabled).toBe(false);
    const insert = template().at(-1)?.submenu as MenuItemConstructorOptions[];
    expect(insert.map((item) => item.label)).toEqual(["Table", "Image link", "Horizontal line"]);
    insert[0]?.click?.({} as never, undefined, {} as never);
    expect(send).toHaveBeenLastCalledWith(desktopIpcChannels.markdownFormatApply, "table");
  });

  it("leaves out annotating and ticking where they do not apply", () => {
    const { reply, rightClick } = setup();
    rightClick();
    reply({ disabled: [], document: { taskToggle: null, canAnnotate: false } });
    expect(labels()).not.toContain("Annotate selection");
    expect(labels()).not.toContain("Tick");
  });

  it("disables the actions the page cannot apply", () => {
    const { reply, rightClick } = setup();
    rightClick();
    reply({ disabled: ["bold"] });
    const enabled = Object.fromEntries(template().map((item) => [item.label, item.enabled]));
    expect(enabled).toMatchObject({ Bold: false, Italic: true, "Bulleted list": true });
  });

  it("opens the plain menu when the page does not answer in time", () => {
    const { reply, rightClick } = setup();
    rightClick();
    vi.advanceTimersByTime(MARKDOWN_FORMAT_TARGET_TIMEOUT_MS);
    expect(labels()).toEqual(EDIT_LABELS);
    reply({ disabled: [] });
    expect(popup).toHaveBeenCalledOnce();
  });

  it.each([null, "yes", { disabled: ["shout"] }, { disabled: [], document: {} }])(
    "shows the plain menu for the answer %j",
    (answer) => {
      const { reply, rightClick } = setup();
      rightClick();
      reply(answer);
      expect(labels()).toEqual(EDIT_LABELS);
    },
  );

  it("ignores other frames and earlier requests", () => {
    const { reply, rightClick } = setup();
    rightClick();
    rightClick();
    reply({ disabled: [] }, 1);
    reply({ disabled: [] }, 2, {});
    expect(popup).not.toHaveBeenCalled();
    reply({ disabled: [] }, 2);
    vi.runAllTimers();
    expect(popup).toHaveBeenCalledOnce();
  });

  it.each([{ isEditable: false }, { frame: {} }])("opens at once for %j", (overrides) => {
    const { rightClick, send } = setup();
    rightClick(overrides);
    expect(popup).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  it("does nothing if the window closes while waiting", () => {
    const { rightClick, window } = setup();
    rightClick();
    window.isDestroyed.mockReturnValue(true);
    vi.runAllTimers();
    expect(popup).not.toHaveBeenCalled();
  });
});
