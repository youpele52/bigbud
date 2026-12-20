import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  privateDirs,
  privateLaunch,
} from "../../../workspace-access/WorkspaceNativeSandbox.launch.ts";
import {
  hostMachine,
  syntheticElf,
} from "../../../workspace-access/WorkspaceNativeSandbox.linux.fixture.ts";
import { clearLinuxPayloads } from "../../../workspace-access/WorkspaceNativeSandbox.linux.payload.ts";
import { recordLinuxSandboxState } from "../../../workspace-access/WorkspaceNativeSandbox.linux.probe.ts";
import {
  piElectronCompanions,
  piLinuxEnv,
  resolveLinuxPrivatePi,
} from "./Adapter.destination.linux.ts";

const LAUNCHER = "/opt/bigbud/bigbud-linux-sandbox";
let root = "";
let previous: string | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bb-pi-linux-")));
  previous = process.env.BIGBUD_LINUX_SANDBOX_BINARY;
  process.env.BIGBUD_LINUX_SANDBOX_BINARY = LAUNCHER;
  recordLinuxSandboxState({ kind: "probed", qualified: true, reason: null, landlockAbi: 6 });
});

afterEach(() => {
  clearLinuxPayloads();
  recordLinuxSandboxState({ kind: "unconfigured" });
  if (previous === undefined) delete process.env.BIGBUD_LINUX_SANDBOX_BINARY;
  else process.env.BIGBUD_LINUX_SANDBOX_BINARY = previous;
  rmSync(root, { recursive: true, force: true });
});

it("never stages app resources and passes the launcher's environment rules", () => {
  expect(piElectronCompanions.some((name) => /resources|asar|\//u.test(name))).toBe(false);
  const env = piLinuxEnv(privateDirs(root, "linux"));
  expect(env).toMatchObject({ ELECTRON_RUN_AS_NODE: "1", PI_CODING_AGENT_DIR: "/state" });
  expect(Object.keys(env).some((key) => /^(?:LD_|HOME$|TMPDIR$|PATH$)/u.test(key))).toBe(false);
});

it("launches the staged Electron in Node mode with only its companions beside it", async () => {
  const app = join(root, "app");
  mkdirSync(app);
  const electron = join(app, "bigbud");
  // Static, so staging never consults a dynamic linker on this host.
  writeFileSync(electron, syntheticElf({ machine: hostMachine }));
  chmodSync(electron, 0o755);
  for (const name of [...piElectronCompanions, "resources.pak", "app.asar"])
    writeFileSync(join(app, name), name);
  const state = join(root, "state");
  mkdirSync(state, { mode: 0o700 });
  const launch = await privateLaunch(
    {
      provider: "pi",
      binary: electron,
      state,
      args: ["--no-addons", "/payload/sdk/entry.mjs"],
      env: piLinuxEnv(privateDirs(state, "linux")),
      port: "4321",
      companions: piElectronCompanions,
    },
    "linux",
  );
  try {
    const payload = launch.args[2]!;
    expect(readdirSync(payload).toSorted()).toEqual(
      ["electron", ...piElectronCompanions].toSorted(),
    );
    expect(launch.args).toContain("ELECTRON_RUN_AS_NODE=1");
    expect(launch.args.slice(launch.args.indexOf("--") + 1)).toEqual([
      "/payload/electron",
      "--no-addons",
      "/payload/sdk/entry.mjs",
    ]);
  } finally {
    await launch.release();
  }
});

it("refuses a backend that is not the desktop app's Electron", async () => {
  // Vitest runs on plain Node, like a headless backend.
  expect(process.versions.electron).toBeUndefined();
  await expect(resolveLinuxPrivatePi(root, "http://127.0.0.1:4321")).rejects.toThrow(
    /Unqualified private Pi/,
  );
});
