import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, session } from "electron";
import { desktopIpcChannels } from "../main.channels";
import { DesktopWindowRegistry } from "../window/DesktopWindowRegistry";
import { configureIpcAuthorization } from "../window/ipcAuthorization";
import { registerBackendStartupIpc } from "../window/ipcHandlers.backendStartup";
import { buildBackendBootstrapEnvelope } from "./backendBootstrapEnvelope";
import { attachBackendChildLifecycle } from "./backendManager.child";
import {
  beginBackendStartup,
  configureBackendStartupState,
  getBackendStartupState,
} from "./backendStartupState";
import { listenForBackendStartupStatus } from "./backendStartupStatusPipe";

// Deliberately omit the product updater, provider discovery, desktop integrations and gateways.
const dir = process.cwd();
const bundle = process.env.BIGBUD_TEST_DESKTOP_SERVER_BUNDLE;
const host = "127.0.0.1";
let child: ChildProcess | undefined;
let endpoint = "";
let stopping = false;
let restart = false;
let phase = "initialization";

async function start(name: string) {
  const generation = beginBackendStartup();
  const reservation = createServer().listen(0, host);
  await once(reservation, "listening");
  const address = reservation.address();
  reservation.close();
  await once(reservation, "close");
  if (!address || typeof address === "string") throw new Error("Missing port");
  const port = address.port;
  const authToken = randomBytes(24).toString("hex");
  endpoint = `ws://${host}:${port}/?token=${authToken}`;
  const backend = spawn(
    bundle ? "/usr/bin/sandbox-exec" : process.env.BIGBUD_TEST_BUN!,
    bundle
      ? [
          "-p",
          '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*"))',
          process.execPath,
          bundle,
          "--bootstrap-fd",
          "3",
        ]
      : ["--no-install", join(dir, "child.mjs"), name],
    {
      cwd: dir,
      env: {
        HOME: dir,
        CFFIXED_USER_HOME: dir,
        TMPDIR: dir,
        PATH: "/usr/bin:/bin:/usr/sbin",
        ...(bundle
          ? {
              ELECTRON_RUN_AS_NODE: "1",
              BIGBUD_STARTUP_STATUS_FD: "4",
              BIGBUD_HOME: dir,
              BIGBUD_NO_BROWSER: "true",
              BIGBUD_DISABLE_CLIPROXY: "1",
              BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:8123/v1",
            }
          : {}),
      },
      stdio: ["ignore", "ignore", "inherit", "pipe", "pipe"],
    },
  );
  child = backend;
  const status = backend.stdio[4];
  const bootstrap = backend.stdio[3];
  if (!status || !("read" in status) || !bootstrap || !("write" in bootstrap))
    throw new Error("Missing startup pipes");
  listenForBackendStartupStatus(status, generation);
  attachBackendChildLifecycle(backend, {
    generation,
    isDevelopmentDiagnostics: false,
    getIsQuitting: () => stopping,
    isExpectedExit: () => stopping,
    getStderrTail: () => "",
    onDisconnected: () => {
      child = undefined;
    },
    closeSession: () => {},
    logLifecycle: () => {},
    scheduleRestart: () => {
      restart = true;
    },
  });
  bootstrap.end(buildBackendBootstrapEnvelope({ port, host, t3Home: dir, authToken }));
}

async function waitFor(label: string, condition: () => boolean) {
  phase = label;
  const deadline = Date.now() + (bundle ? 15000 : 6000);
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Deadline");
    await delay(20);
  }
}

async function run() {
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest((request, callback) => {
    const url = new URL(request.url);
    callback({
      cancel: url.protocol !== "file:" && !(url.protocol === "ws:" && url.hostname === host),
    });
  });
  const registry = new DesktopWindowRegistry();
  configureIpcAuthorization(registry);
  configureBackendStartupState(desktopIpcChannels.backendStartupState, false);
  registerBackendStartupIpc({
    GET_WS_URL_CHANNEL: desktopIpcChannels.getWsUrl,
    BACKEND_STARTUP_GET_STATE_CHANNEL: desktopIpcChannels.backendStartupGetState,
    getMainWindow: () => registry.get("main"),
    getBackendStartupState,
    getBackendWsUrl: () => endpoint,
  });
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(dir, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  registry.register("main", window);
  let loads = 0;
  window.webContents.on("did-finish-load", () => {
    loads++;
  });
  await window.loadFile(
    join(dir, "index.html"),
    bundle ? { query: { fixture: join(dir, "note.txt") } } : {},
  );
  await start("first");
  await waitFor("initial welcome", () => window.getTitle() === "first:retained draft");
  await window.webContents.executeJavaScript(
    `document.querySelector('textarea').value = 'edited draft'`,
  );
  child!.kill("SIGTERM");
  await waitFor("restart requested", () => restart && getBackendStartupState().status === "idle");
  await start("second");
  await waitFor("resubscription", () => window.getTitle() === "first,second:edited draft");
  if (loads !== 1 || getBackendStartupState().generation !== 2)
    throw new Error("Unexpected navigation");
}

async function finish(code: number) {
  stopping = true;
  if (child) {
    const closed = once(child, "close");
    child.kill("SIGTERM");
    await closed;
  }
  app.exit(code);
}
void run().then(
  () => finish(0),
  () => {
    console.error(`Desktop fixture failed during ${phase} (${getBackendStartupState().status})`);
    return finish(1);
  },
);
