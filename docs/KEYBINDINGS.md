# Keybindings

bigbud stores custom keybindings at `<stateDir>/keybindings.json`. The default packaged-server path is `~/.bigbud/userdata/keybindings.json`; development uses `~/.bigbud/dev/keybindings.json`. A custom `BIGBUD_HOME` or release-channel identity changes the base directory. See [release identity and data isolation](./development/release.md#side-by-side-identity-and-data-isolation).

The file is a JSON array of rules, for example:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

These are example overrides, not the defaults. The server merges custom rules with defaults, backfills missing default commands on startup, and reports configuration issues. Exact unchanged stock defaults are migrated when their default changes; custom rules and explicit `when` guards are preserved. See the [schema](../packages/contracts/src/server/keybindings.ts) and [configuration service](../apps/server/src/keybindings/keybindings.ts).

## Editing shortcuts

Open **Settings → Keybindings** to search actions, record a replacement, inspect conditions and conflicts or reset bindings. The advanced file remains available. A custom command can have several conditional rules. Editing one rule should not erase the others; resetting a command restores the whole default group. If another editor changes the file, reload before saving again. Older servers without editing support require the advanced file workflow.

## Voice shortcuts

Voice is opt-in. The desktop shortcut defaults to **Option+V** on macOS and **Alt+V** elsewhere. **Hold to talk** starts on press and finishes on release of the main key. **Tap to toggle** uses two distinct presses. Clicking the microphone or tray control still starts or stops recording. A previously enabled profile without a mode must confirm the new behavior before keyboard activation resumes. Pause and custom keys are preserved.

The voice control in Keybindings and Voice edits one **local device** preference, never a remote `keybindings.json` rule. Use **Practice shortcut** to test key delivery without starting the microphone. If registration fails, check again, try an alternative or choose in-app scope. A suggestion is not a reservation. OS registration cannot detect every app-specific shortcut or identify every owner. Option+V can replace `√`; Alt+V can intercept menu shortcuts.

Global Hold requires reliable release evidence. macOS and Windows use native registration and active-key checks. Linux Hold is unavailable because the helper cannot verify the selected key alone. On X11, global Toggle requires a successful shortcut practice. Native Wayland global registration is unavailable. An unverified binding is not ready for dictation. If a mode is unavailable, choose a supported alternative explicitly or use the mic. No mode change occurs automatically.

## Defaults

`mod` is `Cmd` on macOS and `Ctrl` on Windows/Linux. The defaults leave ordinary Windows/Linux Ctrl-letter input available to a focused shell (notably Ctrl+B, Ctrl+P, and Ctrl+L); macOS Cmd bindings remain available there. Safe Shift-modified workspace shortcuts work while a terminal is focused. IME composition and AltGr input are not treated as shortcuts.

| Shortcut          | Command                           | Default context               |
| ----------------- | --------------------------------- | ----------------------------- |
| `mod+j`           | `terminal.toggle`                 | Outside terminal, or on macOS |
| `mod+shift+j`     | `terminalPanel.toggle`            | Any                           |
| `mod+b`           | `sidebar.toggle`                  | Outside terminal, or on macOS |
| `mod+,`           | `settings.toggle`                 | Any                           |
| `mod+f`           | `search.toggle`                   | Outside terminal              |
| `mod+f`           | `terminal.find`                   | Terminal focused              |
| `mod+d`           | `terminal.split`                  | Terminal focused              |
| `mod+shift+d`     | `terminal.splitDown`              | Terminal focused              |
| `mod+n`           | `terminal.new`                    | Terminal focused              |
| `mod+w`           | `terminal.close`                  | Terminal focused              |
| `mod+w`           | `rightPanel.closeTab`             | Outside terminal              |
| `mod+g`           | `git.toggle`                      | Outside terminal, or on macOS |
| `mod+shift+g`     | `diff.toggle`                     | Any                           |
| `mod+shift+b`     | `browser.toggle`                  | Any                           |
| `mod+shift+e`     | `files.toggle`                    | Any                           |
| `alt+mod+b`       | `rightPanel.toggle`               | Outside terminal, or on macOS |
| `mod+t`           | `rightPanel.newTab`               | Outside terminal, or on macOS |
| `mod+p`           | `commandPalette.toggle`           | Outside terminal, or on macOS |
| `mod+l`           | `chat.focus`                      | Outside terminal, or on macOS |
| `mod+n`           | `chat.new`                        | Outside terminal              |
| `mod+alt+n`       | `chat.newLocal`                   | Outside terminal              |
| `mod+shift+n`     | `notes.toggle`                    | Any                           |
| `mod+shift+s`     | `sidecar.toggle`                  | Any                           |
| `mod+shift+t`     | `planCard.toggle`                 | Any                           |
| `mod+o`           | `project.open`                    | Outside terminal, or on macOS |
| `mod+shift+o`     | `editor.openFavorite`             | Any                           |
| `mod+shift+[`     | `thread.previous`                 | Any                           |
| `mod+shift+]`     | `thread.next`                     | Any                           |
| `mod+1` … `mod+9` | `thread.jump.1` … `thread.jump.9` | Any                           |

The authoritative defaults are [`DEFAULT_KEYBINDINGS`](../packages/shared/src/keybindings.defaults.ts). Existing user overrides can differ from these defaults.

## Built-in keys

These keys are fixed and cannot be changed through `keybindings.json`.

| Where                 | Keys                                                                       | Action                                                                       |
| --------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Terminal              | `→` or `Tab`                                                               | Accept the shown command suggestion. Without one, the key goes to the shell. |
| Terminal              | `Ctrl+L`; also `Cmd+K` on macOS                                            | Clear the terminal                                                           |
| Terminal              | `Shift+Enter`                                                              | Insert a new line                                                            |
| Terminal              | `Option+←` / `Option+→` on macOS; `Ctrl` or `Alt` with `←` / `→` elsewhere | Move by word                                                                 |
| Terminal              | `Cmd+←` / `Cmd+→` (macOS only)                                             | Move to the start or end of the line                                         |
| Terminal              | `Cmd+Backspace` (macOS only)                                               | Delete to the start of the line                                              |
| Chat composer         | `Enter`                                                                    | Send, or choose the highlighted menu item                                    |
| Chat composer         | `Shift+Enter`                                                              | Insert a new line                                                            |
| Chat composer         | `Shift+Tab`                                                                | Toggle plan mode                                                             |
| Desktop browser panel | `mod+r`                                                                    | Reload the page                                                              |
| Desktop browser panel | `mod+shift+r`                                                              | Reload and ignore the cache                                                  |
| Desktop browser panel | `mod+shift+c`                                                              | Toggle the browser menu                                                      |
| Browser annotation    | `mod+enter`                                                                | Send the annotation                                                          |
| Browser annotation    | `Esc`                                                                      | Cancel the annotation                                                        |
| Desktop window        | `mod+=` / `mod+-` / `mod+0`                                                | Zoom in, zoom out, or return to actual size                                  |
| Sidebar threads       | `mod`-click / `Shift`-click                                                | Select several threads, or a range                                           |

## Double Escape to stop

While the main chat, a side chat, or the compact assistant window shows its Stop button, pressing `Esc` twice within 500 ms stops the thread exactly like clicking Stop, including the confirmation when background subagents are running. A hint appears, and is announced to screen readers, after the first press. This gesture is built in and not configurable through `keybindings.json`; Automations composers and settings do not use it.

While any open chat in the window is being read aloud, including while its reply loads, its spoken summary is prepared, or the reading is paused, the gesture stops the reading instead, and holding `Esc` for 500 ms does the same. The thread keeps running; once the reading has stopped, a new double `Esc` stops the thread. Holding `Esc` never stops a thread.

It acts on the chat area that has focus, otherwise the main chat composer. A single `Esc` keeps its usual meaning: Escapes that close a menu, dialog, popup, toast, or editor, or that reach the terminal, an unrelated text field, or the browser panel's page, do not count. Auto-repeat is ignored; modified Escapes, Escapes during IME composition, any other key, and any click or tap reset the first press.

## Available commands

- `terminal.toggle`, `terminalPanel.toggle`: toggle the terminal drawer or terminal panel.
- `terminal.split`, `terminal.splitDown`: split the focused terminal to the right or below, respectively.
  Both terminal placements offer **Split right** and **Split bottom** in the toolbar split menu and show their configured shortcuts when bound.
- `terminal.new`, `terminal.close`, `terminal.find`: create, close, or search a terminal.
- `git.toggle`, `diff.toggle`, `browser.toggle`, `files.toggle`, `notes.toggle`: toggle the corresponding workspace panel.
- `rightPanel.toggle`, `rightPanel.newTab`, `rightPanel.closeTab`: toggle the right panel, open its panel switcher, or close its active tab.
- `commandPalette.toggle`, `sidebar.toggle`, `settings.toggle`, `search.toggle`: toggle the corresponding interface.
- `chat.focus`: focus the chat composer.
- `chat.new`: create a chat in the active thread or draft's project, preserving its branch/worktree directory. Without an active thread, use the selected project; with no selection, use Chats and the configured default chat directory.
- `chat.newLocal`: always create a chat in the built-in Chats section using the configured default chat directory (`defaultChatCwd`, initially `~/Documents`), without inheriting a project or worktree.
- Both commands retain saved-draft reuse. Terminal-focused shortcuts remain unchanged.
- `sidecar.toggle`, `planCard.toggle`: toggle Sidecar or the floating Tasks/Plan card.
- `project.open`: open the project picker.
- `editor.openFavorite`: open the active workspace in the preferred editor.
- `thread.previous`, `thread.next`, `thread.jump.1` … `thread.jump.9`: navigate sidebar threads.
- `script.{id}.run`: run a project script, for example `script.test.run`.

## Rule shape and key syntax

- `key` (required): a shortcut such as `mod+j`, `ctrl+k`, or `cmd+shift+d`.
- `command` (required): an action ID from the schema.
- `when` (optional): a boolean expression controlling when the shortcut is active.

Supported modifiers include `mod`, `cmd`/`meta`, `ctrl`/`control`, `shift`, and `alt`/`option`.

## Conditions and precedence

Available context keys are `terminalFocus`, `terminalOpen`, and client-resolved `isMac`. Expressions support `!`, `&&`, `||`, and parentheses. Unknown condition keys evaluate to `false`. The built-in `isMac` condition reflects the client platform; explicit custom `when` clauses remain unchanged.

Terminal editing shortcuts (`terminal.split`, `terminal.splitDown`, `terminal.new`, and `terminal.close`) must check actual terminal focus before consuming a key event or changing terminal state. The action handler enforces this even when a custom binding omits `when` or uses a broader condition. `terminal.find`, clear, cursor movement, and input-editing shortcuts are handled by the focused xterm instance. An open or visible terminal is insufficient: focus in the composer, rename field, find field, menus, or other controls does not count as terminal focus. Explicit toolbar and menu clicks remain available without terminal keyboard focus.

Examples:

- `"terminalFocus"`
- `"terminalOpen && !terminalFocus"`
- `"terminalFocus || terminalOpen"`

The last matching active rule wins, including when several commands use the same key. See the [compiler](../apps/server/src/keybindings/keybindings.compiler.ts) for validation and default-merge behavior.
