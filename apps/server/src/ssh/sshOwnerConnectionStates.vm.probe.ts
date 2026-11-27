import { isUnsentOwnerError } from "./sshOwnerPickerProof.client.session.queue.ts";
import { sleep, vmDescriptor } from "./sshOwnerConnectionStates.vm.fixture.ts";
import {
  readSshOwnerProductionOwner,
  type SshOwnerProductionRegistration,
} from "./sshOwnerProductionRegistry.ts";

/**
 * VM measurement helpers (value-free): a counting owner read that records each bound-target
 * method's failures by owner code, and an owner-latency probe with a local-only verb.
 *
 * @module sshOwnerConnectionStates.vm.probe
 */
/** Failures per method: owner code, whether it was never sent, and the slowest one. */
export type CallFailures = Map<string, { codes: Record<string, number>; maxMs: number }>;

const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  const name = (error as { name?: unknown } | null)?.name;
  return typeof code === "string" ? code : typeof name === "string" ? name : "other";
};

/** The live owner, with every bound-target call counted (and its failures recorded) by method. */
export function countingRead(counts: Map<string, number>, failures: CallFailures = new Map()) {
  return (): SshOwnerProductionRegistration | undefined => {
    const live = readSshOwnerProductionOwner();
    if (!live) return live;
    const handle = new Proxy(live.handle, {
      get(target, property, receiver) {
        if (property !== "target") return Reflect.get(target, property, receiver);
        return (...args: Parameters<typeof live.handle.target>) => {
          const bound = target.target(...args);
          return new Proxy(bound, {
            get(inner, name) {
              const value = Reflect.get(inner, name) as unknown;
              if (typeof value !== "function") return value;
              return (...call: unknown[]) => {
                const method = String(name);
                counts.set(method, (counts.get(method) ?? 0) + 1);
                const started = performance.now();
                const result = (value as (...a: unknown[]) => unknown).apply(inner, call);
                if (!(result instanceof Promise)) return result;
                return result.catch((error: unknown) => {
                  const entry = failures.get(method) ?? { codes: {}, maxMs: 0 };
                  const key = `${codeOf(error)}${isUnsentOwnerError(error) ? ":unsent" : ""}`;
                  entry.codes[key] = (entry.codes[key] ?? 0) + 1;
                  entry.maxMs = Math.max(entry.maxMs, Math.round(performance.now() - started));
                  failures.set(method, entry);
                  throw error;
                });
              };
            },
          });
        };
      },
    });
    return { ...live, handle };
  };
}

export const percentile = (values: number[], p: number) =>
  values.length === 0
    ? 0
    : values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;

/** Probes owner latency with a local-only verb every 50 ms until `stop` resolves. */
export async function probeLatency(until: Promise<unknown>) {
  const live = readSshOwnerProductionOwner()!;
  const descriptor = await live.descriptorFor(vmDescriptor("key").targetId);
  const bound = live.handle.target(descriptor, { signal: undefined });
  const samples: number[] = [];
  const state = { done: false };
  void until.finally(() => (state.done = true));
  while (!state.done) {
    const started = performance.now();
    await bound.inspectCredential().catch(() => undefined);
    samples.push(performance.now() - started);
    await sleep(50);
  }
  return {
    p50: Math.round(percentile(samples, 0.5)),
    max: Math.round(Math.max(0, ...samples)),
    n: samples.length,
  };
}
