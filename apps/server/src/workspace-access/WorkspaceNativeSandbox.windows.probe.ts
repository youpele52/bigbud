import { copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { probeSandbox, sandboxProbeCell } from "./WorkspaceNativeSandbox.probe.ts";

const cell = sandboxProbeCell();
/** The Windows launcher's (`crates/bigbud-windows-sandbox`) qualification state. */
export const windowsSandboxState = cell.get;
/** Test seam and the probe layer's only writer. */
export const recordWindowsSandboxState = cell.set;

const LAUNCHER_NAME = "bigbud-windows-sandbox.exe";

/**
 * Stages a payload holding only the launcher, a disposable state folder and real host
 * targets the AppContainer must not reach: a sibling file, a project's AGENTS.md, the
 * user's home folder and a machine-wide file under `%ProgramData%`. App packages can read
 * most of `C:\Windows`, so the "system file" is one normal users can read but app
 * packages cannot (see `crates/bigbud-windows-sandbox/src/probe/checks.rs`).
 */
async function stage(binary: string, root: string, track: (folder: string) => void) {
  const payload = join(root, "payload");
  const project = join(root, "work", "project");
  await mkdir(payload);
  await mkdir(join(root, "state"));
  await mkdir(project, { recursive: true });
  await copyFile(binary, join(payload, LAUNCHER_NAME));
  await writeFile(join(root, "work", "sibling.txt"), "bigbud probe sibling\n");
  await writeFile(join(project, "AGENTS.md"), "bigbud probe instructions\n");
  const machine = await mkdtemp(
    join(process.env.ProgramData ?? "C:\\ProgramData", "bigbud-sandbox-probe-"),
  );
  track(machine);
  await writeFile(join(machine, "system.txt"), "bigbud probe machine file\n");
  return [
    "probe",
    "--payload",
    payload,
    "--state",
    join(root, "state"),
    "--home",
    homedir(),
    "--sibling",
    join(root, "work", "sibling.txt"),
    "--agents",
    join(project, "AGENTS.md"),
    "--system-file",
    join(machine, "system.txt"),
  ];
}

export const probeWindowsSandbox = (binary: string) =>
  probeSandbox(binary, (root, track) => stage(binary, root, track));

/**
 * Probes once at backend start on Windows when the desktop staged the launcher
 * (`BIGBUD_WINDOWS_SANDBOX_BINARY`). Until it finishes, isolation is refused.
 */
export const WorkspaceWindowsSandboxProbeLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const binary = process.env.BIGBUD_WINDOWS_SANDBOX_BINARY?.trim();
    if (process.platform !== "win32" || !binary) return;
    recordWindowsSandboxState({ kind: "pending" });
    yield* Effect.forkScoped(
      probeWindowsSandbox(binary).pipe(
        Effect.tap((verdict) => Effect.sync(() => recordWindowsSandboxState(verdict))),
      ),
    );
  }),
);
