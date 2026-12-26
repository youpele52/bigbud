import type { MenuItemConstructorOptions } from "electron";
import type {
  MarkdownFormatTarget,
  MarkdownMenuAction,
} from "@bigbud/contracts/server/ipc.desktopMarkdownFormatting.ts";
import { MARKDOWN_MENU_LABELS } from "./markdownFormatting.validation";

const HEADING_ACTIONS = [
  "heading-1",
  "heading-2",
  "heading-3",
  "heading-4",
  "heading-5",
  "heading-6",
] as const;

const SEPARATOR: MenuItemConstructorOptions = { type: "separator" };

/** The formatting part of the edit menu. Documents get more actions than the chat composer. */
export function buildMarkdownFormattingItems(
  target: MarkdownFormatTarget,
  apply: (action: MarkdownMenuAction) => void,
): MenuItemConstructorOptions[] {
  const disabled: ReadonlyArray<MarkdownMenuAction> = target.disabled;
  const toItem = (
    action: MarkdownMenuAction,
    label = MARKDOWN_MENU_LABELS[action],
  ): MenuItemConstructorOptions => ({
    label,
    enabled: !disabled.includes(action),
    click: () => apply(action),
  });
  const heading: MenuItemConstructorOptions = {
    label: "Heading",
    submenu: HEADING_ACTIONS.map((action) => toItem(action)),
  };

  const { document } = target;
  if (!document) {
    return [
      SEPARATOR,
      toItem("bold"),
      toItem("italic"),
      toItem("code"),
      SEPARATOR,
      toItem("bullets"),
      toItem("numbers"),
      heading,
    ];
  }
  return [
    ...(document.canAnnotate ? [SEPARATOR, toItem("annotate")] : []),
    SEPARATOR,
    toItem("bold"),
    toItem("italic"),
    toItem("strikethrough"),
    toItem("code"),
    toItem("link"),
    toItem("clear"),
    SEPARATOR,
    heading,
    toItem("bullets"),
    toItem("numbers"),
    toItem("tasks"),
    ...(document.taskToggle
      ? [toItem("toggle-tasks-done", document.taskToggle === "tick" ? "Tick" : "Untick")]
      : []),
    toItem("quote"),
    toItem("code-block"),
    {
      label: "Insert",
      submenu: [toItem("table"), toItem("image"), toItem("rule")],
    },
  ];
}
