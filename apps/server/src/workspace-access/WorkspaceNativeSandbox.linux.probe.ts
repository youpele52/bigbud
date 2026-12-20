import { chmod, copyFile, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  type SandboxProbeState,
  decodeSandboxVerdict,
  probeSandbox,
  sandboxProbeCell,
} from "./WorkspaceNativeSandbox.probe.ts";

/** The Linux launcher's (`crates/bigbud-linux-sandbox`) qualification state. */
export type LinuxSandboxState = SandboxProbeState;

const cell = sandboxProbeCell();
export const linuxSandboxState = cell.get;
/** Test seam and the probe layer's only writer. */
export const recordLinuxSandboxState = cell.set;
export const decodeLinuxSandboxVerdict = decodeSandboxVerdict;

const LAUNCHER_NAME = "bigbud-linux-sandbox";
const PROBE_MODEL_PORT = "41000";

/**
 * Stages a payload holding only the launcher, a disposable state directory and real
 * host targets the sandbox must not reach (a sibling file, a project's AGENTS.md and
 * the user's home folder). This qualifies the launcher's base profile; per-provider
 * read-only binds are probed when provider pins exist.
 */
async function stage(binary: string, root: string) {
  const payload = join(root, "payload");
  const project = join(root, "work", "project");
  await mkdir(payload, { mode: 0o700 });
  await mkdir(join(root, "state"), { mode: 0o700 });
  await mkdir(project, { recursive: true, mode: 0o700 });
  await copyFile(binary, join(payload, LAUNCHER_NAME));
  await chmod(join(payload, LAUNCHER_NAME), 0o700);
  await writeFile(join(root, "work", "sibling.txt"), "bigbud probe sibling\n");
  await writeFile(join(project, "AGENTS.md"), "bigbud probe instructions\n");
  // The installed launcher runs the probe (an AppArmor opt-in names that exact
  // path); the payload copy is only what runs inside the sandbox.
  return [
    "probe",
    "--payload",
    payload,
    "--state",
    join(root, "state"),
    "--model-port",
    PROBE_MODEL_PORT,
    "--home",
    homedir(),
    "--sibling",
    join(root, "work", "sibling.txt"),
    "--agents",
    join(project, "AGENTS.md"),
  ];
}

export const probeLinuxSandbox = (binary: string) =>
  probeSandbox(binary, (root) => stage(binary, root));

/**
 * Probes once at backend start on Linux when the desktop staged the launcher
 * (`BIGBUD_LINUX_SANDBOX_BINARY`). Until it finishes, isolation is refused.
 */
export const WorkspaceLinuxSandboxProbeLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const binary = process.env.BIGBUD_LINUX_SANDBOX_BINARY?.trim();
    if (process.platform !== "linux" || !binary) return;
    recordLinuxSandboxState({ kind: "pending" });
    yield* Effect.forkScoped(
      probeLinuxSandbox(binary).pipe(
        Effect.tap((verdict) => Effect.sync(() => recordLinuxSandboxState(verdict))),
      ),
    );
  }),
);
