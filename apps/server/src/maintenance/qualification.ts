import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as Schema from "effect/Schema";
import { nativeWorker } from "../delivery/native.ts";
import { releaseMetadata } from "./releaseMetadata.ts";
import { managerPath } from "./tools.ts";
import {
  begin,
  identify,
  offer,
  PreviewResult,
  RestartResult,
  status,
  VerifyResult,
  type StepKind,
  type StepStatus,
} from "./worker.ts";

/**
 * `update` runs a real update, `quit` also kills the worker while the installer runs, and `fail`
 * cuts the installer off the network after the preview.
 */
export type QualificationMode = "update" | "quit" | "fail";
export interface QualificationInput {
  /** The native worker's name for the tool. */
  readonly tool: string;
  /** A disposable home folder. The worker refuses the account's real one. */
  readonly home: string;
  readonly launcher: string;
  readonly mode: QualificationMode;
  /** Settings and login files that must stay byte for byte the same. */
  readonly watch: ReadonlyArray<string>;
  readonly worker: string;
}

const digest = (path: string) =>
  readFile(path).then(
    (bytes) => createHash("sha256").update(bytes).digest("hex"),
    () => "missing",
  );
const within = (parent: string, path: string) =>
  path.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** Everything must live inside the disposable home, so the user's own tools cannot be reached. */
export async function disposableHome(home: string, paths: ReadonlyArray<string>) {
  if (!isAbsolute(home)) throw new Error("The disposable home must be an absolute path.");
  const root = await realpath(home);
  const real = await Promise.all([homedir(), userInfo().homedir].map((path) => realpath(path)));
  if (real.some((path) => path === root || within(root, path)))
    throw new Error("This is a real home folder. Use a disposable one.");
  for (const path of paths) {
    const parent = await realpath(join(path, ".."));
    if (parent !== root && !within(root, parent))
      throw new Error("Every path must be inside the disposable home.");
  }
  return root;
}

async function installerStarted(operations: string) {
  for (const name of await readdir(operations)) {
    const text = await readFile(join(operations, name, "state.json"), "utf8").catch(() => null);
    const { steps } = text
      ? (JSON.parse(text) as { steps: { process: unknown }[] })
      : { steps: [] };
    if (steps.at(-1)?.process) return true;
  }
  return false;
}

/** One gate G1 run: the same questions and steps the server uses, on a disposable installation. */
export async function runQualification(input: QualificationInput) {
  const { tool, launcher, mode } = input;
  const home = await disposableHome(input.home, [launcher, ...input.watch]);
  const state = join(home, "journal", `${Date.now()}`);
  await mkdir(state, { recursive: true, mode: 0o700 });
  await mkdir(join(home, "tmp"), { recursive: true });
  const script = join(state, "worker.sh");
  const open = async (offline: boolean) => {
    // The worker inherits only an allowlist, so the disposable values go into its script.
    const lines = [
      "#!/bin/sh",
      `export HOME='${home}' TMPDIR='${home}/tmp'`,
      ...(offline ? ["export HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9"] : []),
      `exec '${input.worker}' --qualify '${tool}' "$@"`,
    ];
    await writeFile(script, lines.join("\n") + "\n");
    await chmod(script, 0o700);
    return nativeWorker("bigbud-maintenance", async () => script, join(state, "operations"));
  };
  let worker = await open(false);
  const steps: { step: StepKind; state: string; code: string | null; seconds: number }[] = [];
  const reopen = async (offline: boolean) => {
    worker.close();
    // The journal has one owner at a time; give the closed worker a moment to release it.
    await sleep(500);
    worker = await open(offline);
  };

  try {
    const watched = await Promise.all(input.watch.map(digest));
    const manager = await managerPath(launcher);
    const found = await identify(worker.request, {
      installation_id: tool,
      tool,
      launcher_path: launcher,
      manager_path: manager,
    });
    if (!found.proof || !found.update_enabled)
      throw new Error(`Not updatable here: ${found.reason_code ?? "unknown"}`);
    const before = found.proof;
    const metadata = found.release_url ? await releaseMetadata(found.release_url) : null;
    const offered = await offer(worker.request, before, metadata);
    const { candidate } = offered;
    if (offered.status !== "available" || !candidate)
      throw new Error(`No update offered: ${offered.reason_code ?? offered.status}`);

    const operation = `qualify-${tool}-${mode}`;
    let approved: string | null = null;
    const run = async (kind: StepKind, whileRunning?: () => Promise<void>): Promise<StepStatus> => {
      const started = Date.now();
      let current = await begin(worker.request, {
        operation_id: operation,
        attempt: 1,
        step: {
          kind,
          installation: before,
          candidate,
          approved_digest: approved,
          grant:
            kind === "install"
              ? {
                  authorized: true,
                  installation_id: before.installation_id,
                  candidate_digest: candidate.digest,
                  grant_generation: 1,
                }
              : null,
        },
      });
      if (whileRunning) await whileRunning();
      while (current.state === "running") {
        await sleep(250);
        current = await status(worker.request, operation);
      }
      const seconds = Math.round((Date.now() - started) / 1000);
      steps.push({
        step: kind,
        state: current.state,
        code: current.failure?.code ?? null,
        seconds,
      });
      return current;
    };
    const must = async (kind: StepKind) => {
      const result = await run(kind);
      if (result.state !== "succeeded")
        throw new Error(`${kind} failed: ${result.failure?.code ?? result.state}`);
      return result;
    };

    await must("refresh");
    const plan = Schema.decodeUnknownSync(PreviewResult)((await must("preview")).result);
    approved = plan.digest;
    await must("snapshot");
    if (mode === "fail") await reopen(true);
    const quit = async () => {
      // As when bigbud is closed mid-update: only once the journal names the running installer.
      for (let n = 0; n < 600 && !(await installerStarted(join(state, "operations"))); n++)
        await sleep(20);
      await reopen(false);
    };
    await run("install", mode === "quit" ? quit : undefined);
    const verified = await run("verify");
    const restart =
      verified.state === "succeeded" && plan.services.length > 0
        ? await run("restart_service")
        : null;
    const after = await identify(worker.request, {
      installation_id: tool,
      tool,
      launcher_path: launcher,
      manager_path: manager,
    });
    const same = (key: "channel" | "source" | "manager_identity" | "installer" | "package_id") =>
      after.proof?.[key] === before[key];
    return {
      tool,
      mode,
      installer: before.installer,
      platform: process.platform,
      arch: process.arch,
      from: before.observed_version,
      offered: candidate.version,
      installed: after.proof?.observed_version ?? null,
      verified:
        verified.state === "succeeded"
          ? Schema.decodeUnknownSync(VerifyResult)(verified.result).version
          : null,
      services: plan.services,
      restarted:
        restart?.state === "succeeded"
          ? Schema.decodeUnknownSync(RestartResult)(restart.result)
          : null,
      changes: plan.changes.map(({ name, kind }) => ({ name, kind })),
      sameInstaller: same("installer") && same("package_id") && same("manager_identity"),
      sameChannel: same("channel") && same("source"),
      settingsUnchanged:
        JSON.stringify(await Promise.all(input.watch.map(digest))) === JSON.stringify(watched),
      steps,
    };
  } finally {
    worker.close();
  }
}
