import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { Caller } from "./WorkspaceTaskAccess.types.ts";

type Access = typeof WorkspaceTaskAccess.Service;
type Listener = (caller: Caller) => void;
const subscriptions = new WeakMap<Access, Set<Listener>>();

export function notifyWorkspaceAccess(access: Access, caller: Caller) {
  for (const listener of subscriptions.get(access) ?? []) listener(caller);
}

// Decorate the single production instance, not a second store or session generation.
// Notifications contain no grants, user text, handles or operation arguments.
export function withWorkspaceAccessEvents(access: Access): Access {
  const listeners = new Set<Listener>();
  const notify = (caller: Caller) =>
    Effect.sync(() => {
      for (const listener of listeners) listener(caller);
    });
  const observed: Access = {
    ...access,
    admit: (input) => Effect.tap(access.admit(input), notify),
    answer: (input) => Effect.tap(access.answer(input), notify),
    resume: (input) => Effect.tap(access.resume(input), notify),
    transition: (...args) => Effect.tap(access.transition(...args), notify),
    revoke: (ref) => Effect.tap(access.revoke(ref), notify),
    reserve: (input) => Effect.tap(access.reserve(input), () => notify(input)),
    dispatch: (input) => Effect.tap(access.dispatch(input), () => notify(input)),
    settle: (input, status, resultId) =>
      Effect.tap(access.settle(input, status, resultId), () => notify(input)),
  };
  subscriptions.set(observed, listeners);
  return observed;
}

export function workspaceAccessInvalidations(access: Access, caller: Caller) {
  return Stream.callback<void>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listeners = subscriptions.get(access);
        const listener: Listener = (changed) => {
          if (
            changed.threadId === caller.threadId &&
            changed.backendId === caller.backendId &&
            Queue.sizeUnsafe(queue) < 1
          )
            Queue.offerUnsafe(queue, undefined);
        };
        listeners?.add(listener);
        // Re-read after attaching to close the initial snapshot/subscription race.
        listener(caller);
        return () => listeners?.delete(listener);
      }),
      (remove) => Effect.sync(remove),
    ),
  );
}
