import { BrowserWindow, clipboard, dialog, screen } from "electron";

const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'"><style>body{background:#1d2025;color:#fff;font:14px system-ui;margin:0;padding:13px 15px}main{display:flex;align-items:center;gap:10px}i{background:#60a5fa;border-radius:50%;width:10px;height:10px}span{flex:1}a{color:#dbeafe;text-decoration:none;padding:5px}a:last-child{color:#cbd5e1}p{font-size:13px;color:#ddd;white-space:pre-wrap;overflow-wrap:anywhere;max-height:52px;overflow:hidden;margin:6px 0}</style><main><i></i><span>Starting…</span><a href="voice-control:stop">Stop</a><a href="voice-control:cancel">Cancel</a></main><p></p>`;
export class Indicator {
  private window: BrowserWindow | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private started = 0;
  private status = "Starting…";
  private preview = "";
  private level = 0;
  private rendering = false;
  private renderPending = false;
  async open(stop: () => void, cancel: () => void) {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(340, area.width);
    const win = new BrowserWindow({
      width,
      height: 62,
      x: Math.round(area.x + (area.width - width) / 2),
      y: area.y + area.height - 140,
      focusable: false,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      fullscreenable: false,
      backgroundColor: "#1d2025",
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.window = win;
    if (process.platform === "darwin") win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      if (url === "voice-control:stop") stop();
      if (url === "voice-control:cancel") cancel();
    });
    win.on("closed", () => {
      if (this.window === win) cancel();
    });
    win.webContents.on("render-process-gone", cancel);
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    if (win.isDestroyed()) throw new Error("Voice indicator unavailable");
    win.showInactive();
    if (!win.isVisible()) throw new Error("Voice indicator not visible");
    this.timer = setInterval(() => this.render(), 250);
  }
  update(status: string) {
    this.status = status;
    if (!this.started && (status === "Listening" || status.startsWith("Recording"))) {
      this.started = Date.now();
    }
    this.render();
  }
  meter(level: number) {
    this.level = Math.min(1, Math.max(0, level));
  }
  text(text: string) {
    this.preview = text.slice(-100);
    this.render();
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
    const [width, height] = win.getSize();
    const next = this.preview ? 118 : 62;
    if (width && height !== next) win.setSize(width, next);
    this.rendering = true;
    void win.webContents
      .executeJavaScript(
        `document.querySelector('a').textContent=${this.status === "Cleaning up…" ? "'Use original'" : "'Stop'"};document.querySelector('span').textContent=${JSON.stringify(label)};document.querySelector('i').style.transform='scale(${1 + this.level})';document.querySelector('p').textContent=${JSON.stringify(this.preview)};void 0`,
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
    const win = this.window;
    this.window = null;
    win?.destroy();
  }
}

export function offerCopy(text: string) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 60_000);
  void dialog
    .showMessageBox({
      message: "Dictation ready",
      detail:
        "The original field could not be verified. Copy the text and paste it where you want it.",
      buttons: ["Copy", "Discard"],
      defaultId: 1,
      cancelId: 1,
      signal: abort.signal,
    })
    .then(({ response }) => {
      if (!abort.signal.aborted && response === 0) clipboard.writeText(text);
    })
    .catch(() => undefined)
    .finally(() => clearTimeout(timer));
  return () => abort.abort();
}
