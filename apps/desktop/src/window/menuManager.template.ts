import type { MenuItemConstructorOptions } from "electron";

/**
 * Explicit equivalent of Electron's `editMenu` role. Each item keeps its role
 * (and so its native behaviour and default accelerator) but carries a
 * sentence-case label instead of Electron's built-in Title Case one.
 */
export function buildEditMenu(isMac: boolean): MenuItemConstructorOptions {
  return {
    label: "Edit",
    submenu: [
      { role: "undo", label: "Undo" },
      { role: "redo", label: "Redo" },
      { type: "separator" },
      { role: "cut", label: "Cut" },
      { role: "copy", label: "Copy" },
      { role: "paste", label: "Paste" },
      ...(isMac
        ? ([
            { role: "pasteAndMatchStyle", label: "Paste and match style" },
            { role: "delete", label: "Delete" },
            { role: "selectAll", label: "Select all" },
            { type: "separator" },
            {
              label: "Substitutions",
              submenu: [
                { role: "showSubstitutions", label: "Show substitutions" },
                { type: "separator" },
                { role: "toggleSmartQuotes", label: "Smart quotes" },
                { role: "toggleSmartDashes", label: "Smart dashes" },
                { role: "toggleTextReplacement", label: "Text replacement" },
              ],
            },
            {
              label: "Speech",
              submenu: [
                { role: "startSpeaking", label: "Start speaking" },
                { role: "stopSpeaking", label: "Stop speaking" },
              ],
            },
          ] satisfies MenuItemConstructorOptions[])
        : ([
            { role: "delete", label: "Delete" },
            { type: "separator" },
            { role: "selectAll", label: "Select all" },
          ] satisfies MenuItemConstructorOptions[])),
    ],
  };
}
