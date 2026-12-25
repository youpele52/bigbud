import { BrowserWindow, clipboard, screen } from "electron";
import { VOICE_WARMING_LABEL, voiceLevelDisplay } from "@bigbud/shared/voiceLevel";
import type { VoiceDelivery } from "./target";

const recoveryLabel: Record<Exclude<VoiceDelivery, "posted">, string> = {
  "restore-failed": "Check your clipboard",
  uncertain: "Check if text was pasted",
  lost: "Original focus lost",
  unavailable: "No text field detected",
  permission: "Allow Accessibility to paste",
  modifiers: "Shortcut keys still held",
  clipboard: "Clipboard unavailable",
  blocked: "App blocked insertion",
  "copy-only": "Auto-paste unavailable",
  helper: "Paste helper unavailable",
  "too-long": "Text too long to paste",
};
// The app's --warning token (amber-500); this standalone page cannot read app CSS.
const amber = "oklch(76.9% 0.188 70.08)";
const barCount = 40;
const html = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<style>
body{margin:0;color:white;font:14px system-ui;user-select:none;overflow:hidden}
main{display:flex;align-items:center;gap:10px;height:56px;box-sizing:border-box;margin:3px;
  padding:0 10px;background:#171717;border:1px solid #ffffff26;border-radius:28px}
a{display:grid;place-items:center;flex:none;color:white;text-decoration:none;border-radius:20px;
  min-width:32px;height:32px}
a:hover{background:#ffffff20}
#stop{background:white;color:#111;font-size:12px}
#stop:hover{background:#ddd}
#stop:not(:empty){padding:0 10px}
#stop:empty:before{content:'';width:6px;height:13px;border:solid currentColor;
  border-width:0 2px 2px 0;transform:translateY(-2px) rotate(45deg)}
section{flex:1;min-width:0}
div,aside{display:flex;align-items:center;gap:8px}
span,p{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;margin:0}
span{font-variant-numeric:tabular-nums}
p{color:#ddd;text-align:center;text-overflow:clip}
aside{flex:1;gap:2px;overflow:hidden;justify-content:flex-end;color:oklch(60.6% .25 292.717)}
i{height:24px;min-width:2px;flex:1;background:currentColor;border-radius:2px;transform:scaleY(.14)}
@media(prefers-reduced-motion:no-preference){i{transition:transform 90ms linear}}
</style>
<main><a href="voice-control:cancel" aria-label="Cancel dictation" title="Cancel dictation">
<svg width="16" height="16" viewBox="0 0 16 16"><path d="M3 3L13 13M3 13L13 3" stroke="currentColor" stroke-width="1.5"/></svg></a>
<section><div><span role="status">Starting…</span><aside aria-hidden="true">${"<i></i>".repeat(barCount)}</aside></div><p></p></section>
<a id="stop" href="voice-control:stop" aria-label="Stop dictation and insert text" title="Stop dictation and insert text"></a></main>`;
export class Indicator {
  private window: BrowserWindow | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private recovery: string | undefined;
  private expires: ReturnType<typeof setTimeout> | undefined;
  private started = 0;
  private status = "Starting…";
  private preview = "";
  private readonly levels = Array.from({ length: barCount }, () => 0);
  private peak = 0;
  private rendering = false;
  private renderPending = false;
  async prepare(stop: () => void, cancel: () => void) {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(340, area.width);
    const win = new BrowserWindow({
      width,
      height: 62,
      x: Math.round(area.x + (area.width - width) / 2),
      y: area.y + 16,
      transparent: true,
      hasShadow: false,
      focusable: false,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      fullscreenable: false,
      backgroundColor: "#00000000",
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.window = win;
    if (process.platform === "darwin") win.setAlwaysOnTop(true, "screen-saver");
    // Electron's default macOS process transformation can displace the editor during target capture.
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      ...(process.platform === "darwin" ? { skipTransformProcessType: true } : {}),
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      if (this.window !== win) return;
      if (this.recovery !== undefined) {
        if (url === "voice-control:copy") {
          try {
            clipboard.writeText(this.recovery);
          } catch {
            this.update("Copy failed. Try again.");
            return;
          }
        } else if (url !== "voice-control:cancel") return;
        this.close();
        return;
      }
      if (url === "voice-control:stop") stop();
      if (url === "voice-control:cancel") cancel();
    });
    const lost = () => {
      if (this.window !== win) return;
      if (this.recovery !== undefined) this.close();
      else cancel();
    };
    win.on("closed", lost);
    win.webContents.on("render-process-gone", lost);
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  }
  show() {
    const win = this.window;
    if (!win || win.isDestroyed()) throw new Error("Voice indicator unavailable");
    win.showInactive();
    if (!win.isVisible()) throw new Error("Voice indicator not visible");
    this.timer = setInterval(() => {
      if (!this.peak && !this.levels.some(Boolean) && this.status !== "Listening") return;
      this.levels.shift();
      this.levels.push(this.peak);
      this.peak = 0;
      this.render();
    }, 100);
  }
  update(status: string) {
    this.status = status;
    if (!this.started && (status === "Listening" || status === VOICE_WARMING_LABEL)) {
      this.started = Date.now();
    }
    this.render();
  }
  meter(level: number) {
    this.peak = Math.max(this.peak, voiceLevelDisplay(level));
  }
  text(text: string) {
    this.preview = text.slice(-100);
    this.render();
  }
  recover(text: string, reason: Exclude<VoiceDelivery, "posted">) {
    clearInterval(this.timer);
    this.preview = "";
    this.recovery = text;
    this.expires = setTimeout(() => this.close(), 60_000);
    this.update(recoveryLabel[reason]);
  }
  private render() {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    if (this.rendering) {
      this.renderPending = true;
      return;
    }
    const elapsed = Math.floor((Date.now() - this.started) / 1000);
    const label =
      this.status === "Listening"
        ? `Listening ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`
        : this.status;
    const cleaning = this.status === "Cleaning up…";
    const recovery = this.recovery !== undefined;
    const action = recovery ? "Copy" : cleaning ? "Use original" : "Stop dictation and insert text";
    this.rendering = true;
    void win.webContents
      .executeJavaScript(
        `{
          const stop = document.getElementById('stop');
          const action=${JSON.stringify(action)};
          if (stop.title!==action) {
            stop.title=stop.ariaLabel=action;
            stop.textContent=${JSON.stringify(cleaning || recovery ? action : "")};
            if (${recovery}) {
              stop.href='voice-control:copy';
              const dismiss=document.querySelector('main > a');
              dismiss.title=dismiss.ariaLabel='Dismiss dictation';
              document.querySelector('aside').style.display='none';
              document.querySelector('span').style.color=${JSON.stringify(amber)};
            }
          }
          const status=document.querySelector('span');
          const label=${JSON.stringify(label)};
          if (status.textContent!==label) status.textContent=label;
          const preview=document.querySelector('p');
          const text=${JSON.stringify(this.preview)};
          if (preview.textContent!==text) {
            preview.textContent=text;
            preview.scrollLeft=preview.scrollWidth;
          }
          document.querySelector('aside').style.color=${JSON.stringify(this.status === VOICE_WARMING_LABEL ? amber : "")};
          const levels=${JSON.stringify(this.levels)};
          document.querySelectorAll('i').forEach((bar,i)=>bar.style.transform='scaleY('+(0.14+0.86*levels[i])+')');
        }`,
      )
      .catch(() => undefined)
      .finally(() => {
        this.rendering = false;
        if (this.renderPending) {
          this.renderPending = false;
          this.render();
        }
      });
  }
  close() {
    clearInterval(this.timer);
    clearTimeout(this.expires);
    this.recovery = undefined;
    const win = this.window;
    this.window = null;
    if (win && !win.isDestroyed()) win.destroy();
  }
}
