import { Effect } from "effect";

import { NativeDirectSshTerminalRefusedError } from "../terminal-host/localTerminalHost.directSsh.owner.port.ts";
import { NativeSshPtyHostLostError } from "../terminal/Services/PTY.ts";
import { makeProductionWorkspaceGitOwner } from "../git/Layers/GitCore.ssh.owner.production.ts";
import { withProductionWorkspaceOwner } from "../ws/wsSshOwnerProduction.workspace.ts";
import { codeOf } from "./sshOwnerConnectionStates.live.fixture.ts";
import { vmConfig, vmDescriptor, type VmMode } from "./sshOwnerConnectionStates.vm.fixture.ts";
import { listProductionRemoteFolders } from "./sshOwnerProductionPicker.ts";
import { readSshOwnerProductionOwner } from "./sshOwnerProductionRegistry.ts";
import { makeProductionTerminalPort } from "./sshOwnerProductionTerminal.ts";
import { LOGIN_PTY_WITNESS } from "./sshOwnerTerminalWitness.ts";
import { makeProductionShellRunner } from "./sshShellRunner.production.ts";

/**
 * The production consumer paths the app uses for one VM target: picker folder list, Files
 * (read and exclusive create, with owner reattach), Git (the `GitCore` owner), the thread shell
 * runner and the native terminal port. Each returns `"ok"` or a value-free failure code.
 *
 * @module sshOwnerConnectionStates.vm.ops
 */
const read = readSshOwnerProductionOwner;
const git = makeProductionWorkspaceGitOwner(read);
const terminals = makeProductionTerminalPort(read);
const signal = () => AbortSignal.timeout(120_000);

/** A failure code, with the in-app prompt kind when the owner asked for a sign-in. */
export const failureCode = (error: unknown): string => {
  if (error instanceof NativeSshPtyHostLostError) return "hostLost";
  if (error instanceof NativeDirectSshTerminalRefusedError) return "refused";
  const prompt =
    typeof error === "object" && error !== null && "authMode" in error
      ? String((error as { authMode: unknown }).authMode)
      : undefined;
  if (prompt) return `prompt:${prompt}`;
  const tag =
    typeof error === "object" && error !== null && "_tag" in error
      ? String((error as { _tag: unknown })._tag)
      : undefined;
  const code = codeOf(error);
  if (code !== "other") return code;
  const cause =
    typeof error === "object" && error !== null && "cause" in error
      ? (error as { cause: unknown }).cause
      : undefined;
  if (cause !== undefined && cause !== error) return failureCode(cause);
  return tag ?? (error instanceof Error ? error.name : "other");
};

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: unknown) => failureCode(error),
  );

export function vmOps(mode: VmMode) {
  const id = vmDescriptor(mode).targetId;
  const cwd = vmConfig!.cwd;
  const shell = makeProductionShellRunner(id, read);
  return {
    id,
    folders: () => outcome(listProductionRemoteFolders({ executionTargetId: id, path: cwd })),
    readFile: (relativePath: string) =>
      outcome(
        withProductionWorkspaceOwner(read, id, (owner) =>
          owner.readSshOwnerWorkspaceFile({
            executionTargetId: id,
            workspaceRoot: cwd,
            relativePath,
            kind: "preview",
          }),
        ),
      ),
    createFile: (relativePath: string) =>
      outcome(
        withProductionWorkspaceOwner(read, id, (owner) =>
          owner.createSshOwnerWorkspaceFile({
            executionTargetId: id,
            workspaceRoot: cwd,
            relativePath,
            contents: Buffer.from("once\n"),
          }),
        ),
      ),
    gitStatus: () =>
      outcome(git.execute({ action: "statusPorcelainV2", executionTargetId: id, cwd }, signal())),
    gitInside: () =>
      outcome(git.execute({ action: "isInsideWorkTree", executionTargetId: id, cwd }, signal())),
    /** One thread command; appends `line` to `threads.log` once per remote run. */
    threadShell: (threadId: string, line: string, delaySeconds = 0) =>
      outcome(
        Effect.runPromise(
          shell.run({
            threadId,
            cwd,
            command: `${delaySeconds > 0 ? `sleep ${delaySeconds}; ` : ""}echo ${line} >> threads.log`,
            timeoutMs: 60_000,
          }),
        ),
      ),
    /** A native terminal pane: open, echo a token, see it (and no witness), close. */
    terminal: async (index: number, holdMs = 0) => {
      const pane = await openPane(id, cwd, index);
      if (typeof pane === "string") return pane;
      await sleep(holdMs);
      return pane.finish();
    },
    /** One open pane (or its failure code): `echo` checks it still answers, `finish` closes. */
    openPane: (index: number) => openPane(id, cwd, index),
    /** `count` panes on this host at once: all open and echo before any closes. */
    terminalsTogether: async (count: number, base: number, holdMs = 0) => {
      const panes = await Promise.all(
        Array.from({ length: count }, (_, index) => openPane(id, cwd, base + index)),
      );
      const live = panes.filter((pane) => typeof pane !== "string").length;
      await sleep(holdMs);
      const outcomes = await Promise.all(
        panes.map((pane) => (typeof pane === "string" ? pane : pane.finish())),
      );
      return { live, outcomes };
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens one pane and sees its echo; `finish` closes it and reports the outcome. */
async function openPane(id: string, cwd: string, index: number) {
  const controller = new AbortController();
  const input = {
    pane: { threadId: `vm-thread-${index}`, terminalId: `vm-term-${index}` },
    targetId: id,
    cwd,
    cols: 80,
    rows: 24,
    shell: "/bin/sh",
  };
  try {
    const binding = await terminals.prepareOpen(input, controller.signal);
    const attachment = await terminals.open(input, binding, controller.signal);
    let text = "";
    const stop = attachment.process.onData((data) => {
      text += data;
    });
    const echo = async (word: string) => {
      const token = `term-${word}-${index}`;
      attachment.process.write(`echo ${token}\n`);
      const deadline = Date.now() + 30_000;
      while (!text.includes(`${token}\r\n`) && Date.now() < deadline) await sleep(50);
      return text.includes(`${token}\r\n`) ? "ok" : "noOutput";
    };
    const token = `term-ok-${index}`;
    await echo("ok");
    return {
      echo,
      finish: async () => {
        try {
          stop();
          await terminals.close(binding, controller.signal);
          if (text.includes(LOGIN_PTY_WITNESS)) return "witnessShown";
          return text.includes(`${token}\r\n`) ? "ok" : "noOutput";
        } catch (error) {
          return failureCode(error);
        } finally {
          controller.abort();
        }
      },
    };
  } catch (error) {
    controller.abort();
    return failureCode(error);
  }
}

/** Value-free tally: `{ ok: n, code: m }`. */
export const tally = (results: ReadonlyArray<string>) =>
  results.reduce<Record<string, number>>((counts, result) => {
    counts[result] = (counts[result] ?? 0) + 1;
    return counts;
  }, {});
