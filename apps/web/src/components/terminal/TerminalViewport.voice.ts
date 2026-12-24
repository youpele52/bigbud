import type { Terminal } from "@xterm/xterm";
import { canUseLocalVoiceInRenderer } from "../voice/voiceAvailability";

export interface AttachTerminalVoiceTargetOptions {
  readonly terminal: Terminal;
  readonly threadId: string;
  readonly terminalId: string;
  /** Admits input exactly like typing (generation sync, lifecycle, input-enabled). */
  readonly admitInput: () => boolean;
}

/** Without bracketed paste a newline would run the partial command, so keep dictation on one line. */
export function formatTerminalDictation(text: string, bracketedPasteMode: boolean): string {
  return bracketedPasteMode ? text : text.replace(/\s*[\r\n]+\s*/g, " ");
}

/**
 * Lets the desktop dictation shortcut land in a focused terminal pane. The native paste helper
 * never targets bigbud itself, so the pane registers as an in-app text target and pastes the
 * transcript through xterm, which applies bracketed paste and the ordered input queue.
 */
export function attachTerminalVoiceTarget(options: AttachTerminalVoiceTargetOptions) {
  const { terminal } = options;
  const voice = canUseLocalVoiceInRenderer() ? window.desktopBridge?.voice : undefined;
  const textarea = terminal.textarea;
  if (!voice || !textarea) return () => {};
  const target = `terminal-${encodeURIComponent(options.threadId)}-${encodeURIComponent(options.terminalId)}`;
  let registered = false;
  const register = (focused: boolean) => {
    if (registered === focused) return;
    registered = focused;
    void voice.command({ type: "text-target", target: focused ? target : null }).catch(() => {
      registered = false;
    });
  };
  const onFocus = () => register(true);
  const onBlur = () => register(false);
  textarea.addEventListener("focus", onFocus);
  textarea.addEventListener("blur", onBlur);
  if (textarea.ownerDocument.activeElement === textarea) register(true);
  const unsubscribe = voice.subscribe((event) => {
    // Only the focused pane answers; a stale view of the same terminal must not settle the insert.
    if (event.type !== "insert" || event.target !== target || !registered) return;
    const delivered = options.admitInput();
    if (delivered)
      terminal.paste(formatTerminalDictation(event.text, terminal.modes.bracketedPasteMode));
    void voice.command({ type: "inserted", id: event.id, delivered }).catch(() => undefined);
  });
  return () => {
    unsubscribe();
    textarea.removeEventListener("focus", onFocus);
    textarea.removeEventListener("blur", onBlur);
    register(false);
  };
}
