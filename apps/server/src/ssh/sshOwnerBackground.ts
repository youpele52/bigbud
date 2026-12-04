import { Effect, ServiceMap } from "effect";

/**
 * Background owner work: automatic polls nobody is looking at (the remote Git status stream,
 * the upstream refresh fetch, the remote folder watch). Such a request never takes a target's
 * one sign-in prompt; the prompt stays for the user's next action.
 *
 * The mark rides on the request's own `AbortSignal`, which already reaches every owner binding
 * unchanged, so no owner method grows a parameter. An Effect caller sets the
 * `SshOwnerBackground` reference; the Effect/Promise boundary marks the signal it hands out.
 *
 * The opposite mark, on the same signal, names the user's own sign-in surface (Verify, the
 * remote folder picker): it shows the prompt itself, so it is handed an open prompt at once.
 *
 * @module sshOwnerBackground
 */
const backgroundSignals = new WeakSet<AbortSignal>();
const promptSignals = new WeakSet<AbortSignal>();

/** Marks `signal` so every owner request it carries is background work. */
export function markBackgroundSignal(signal: AbortSignal): AbortSignal {
  backgroundSignals.add(signal);
  return signal;
}

export function isBackgroundSignal(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && backgroundSignals.has(signal);
}

/**
 * Marks `signal` (a fresh one when absent) as the user's sign-in surface: its requests get the
 * target's sign-in prompt at once, never waiting behind one another caller took.
 */
export function markPromptSignal(signal: AbortSignal = new AbortController().signal): AbortSignal {
  promptSignals.add(signal);
  return signal;
}

export function isPromptSignal(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && promptSignals.has(signal);
}

/** Set for an Effect region whose owner requests are automatic, not the user's own action. */
export const SshOwnerBackground = ServiceMap.Reference<boolean>("bigbud/ssh/SshOwnerBackground", {
  defaultValue: () => false,
});

/** Runs `effect` as background owner work. */
export const asSshOwnerBackground = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => Effect.provideService(effect, SshOwnerBackground, true);

/** The signal-taking promise for `Effect.tryPromise`, marked when the region is background. */
export const markIfBackground = Effect.fn("markIfBackground")(function* <A>(
  run: (signal: AbortSignal) => Promise<A>,
) {
  const background = yield* SshOwnerBackground;
  return (signal: AbortSignal) => run(background ? markBackgroundSignal(signal) : signal);
});
