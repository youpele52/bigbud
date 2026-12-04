import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TerminalActivityShape } from "../Services/TerminalActivity.ts";
import { resolveTerminalHookBinary } from "./terminalHookBinary.ts";
import { TerminalHookControlOwner } from "./terminalHookControl.owner.ts";
import type {
  TerminalHookLifecycle,
  TerminalHookLifecycleBinding,
} from "./terminalHookControl.protocol.ts";

type Activity = Pick<TerminalActivityShape, "finished"> &
  Partial<Pick<TerminalActivityShape, "agentStatus">>;

export async function startTerminalHookOwner(
  activity: Activity,
  environment: NodeJS.ProcessEnv = process.env,
) {
  if (
    environment.BIGBUD_TERMINAL_HOOKS_ENABLED !== undefined &&
    environment.BIGBUD_TERMINAL_HOOKS_ENABLED !== "1"
  )
    return undefined;
  const executable = resolveTerminalHookBinary(environment);
  if (!executable) return undefined;
  const directory = await mkdtemp(join(tmpdir(), "bbh-"));
  // Only remove an empty directory; never sweep files from an ambiguous shutdown.
  const cleanup = () => rmdir(directory).catch(() => undefined);
  try {
    return await TerminalHookControlOwner.start({
      executable,
      socketPath: join(directory, "c"),
      launchSocketPath: join(directory, "l"),
      nativeLaunchListener: process.platform === "win32",
      cleanup,
      activity,
    });
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export function localTerminalHookLifecycle(
  enabled: () => boolean,
  start: () => Promise<TerminalHookLifecycle | undefined>,
  subscribe?: (listener: () => void) => () => void,
): TerminalHookLifecycle {
  let opening: Promise<TerminalHookLifecycle | undefined> | undefined;
  let retiring = Promise.resolve();
  let active: TerminalHookLifecycle | undefined;
  let generation = 0;
  let retryAfter = 0;
  let closed = false;
  const retire = () => {
    generation++;
    const pending = opening;
    const previous = active;
    opening = undefined;
    active = undefined;
    retryAfter = 0;
    retiring = Promise.all([retiring, pending, previous?.close()]).then(
      () => undefined,
      () => undefined,
    );
  };
  let lastEnabled = enabled();
  const unsubscribe = subscribe?.(() => {
    const next = enabled();
    if (lastEnabled && !next) retire();
    lastEnabled = next;
  });
  const current = (epoch: number) => epoch === generation && !closed && enabled();
  const owner = (epoch: number) => {
    if (!current(epoch) || Date.now() < retryAfter) return undefined;
    if (active) return active;
    if (opening) return opening;
    const pending = retiring
      .then(async () => {
        if (!current(epoch)) return undefined;
        const value = await start();
        if (!current(epoch)) {
          await value?.close();
          return undefined;
        }
        active = value;
        return value;
      })
      .finally(() => {
        if (opening !== pending) return;
        opening = undefined;
        if (!active) retryAfter = Date.now() + 30_000;
      });
    opening = pending;
    return pending;
  };
  const fenced = (binding: TerminalHookLifecycleBinding, epoch: number) => ({
    ...binding,
    isCurrent: () => current(epoch) && binding.isCurrent(),
  });
  return {
    attach: async (binding) => {
      const epoch = generation;
      const live = await owner(epoch);
      return live && current(epoch) ? live.attach(fenced(binding, epoch)) : () => Promise.resolve();
    },
    registerShell: async (binding) => {
      const epoch = generation;
      const live = await owner(epoch);
      if (!live || !current(epoch)) throw new Error("Terminal launch broker is unavailable");
      return live.registerShell(fenced(binding, epoch));
    },
    hasStructuredLaunch: (thread, pane) => active?.hasStructuredLaunch?.(thread, pane) ?? false,
    close: async () => {
      if (!closed) {
        closed = true;
        unsubscribe?.();
        retire();
      }
      await retiring;
    },
  };
}
