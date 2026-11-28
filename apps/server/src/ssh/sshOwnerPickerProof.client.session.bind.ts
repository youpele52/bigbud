/**
 * Binds one target on the owner session for per-target requests (W3.7).
 *
 * The descriptor is sent with every request; the owner keeps the generation and reports
 * it back. Every request goes through the target's connection gate and then the session
 * queue. A binding may carry the caller's `AbortSignal` (Effect interruption): it reaches
 * every gate wait and the queue, so an interrupted caller's request is never started.
 *
 * @module sshOwnerPickerProof.client.session.bind
 */
import { descriptorRuntimeId } from "./sshConnectionStates.ts";
import { credentialPromptFor } from "./sshOwnerPickerProof.client.credentialPrompt.ts";
import { makePickerProofHealthClient } from "./sshOwnerPickerProof.client.health.ts";
import {
  makePickerProofListClient,
  type SendPickerCancel,
} from "./sshOwnerPickerProof.client.list.ts";
import { makePickerProofProductionProxyClient } from "./sshOwnerPickerProof.client.productionProxy.ts";
import type { SessionQueueRunOptions } from "./sshOwnerPickerProof.client.session.queue.ts";
import {
  EMPTY,
  type createSessionExchange,
  type TargetState,
} from "./sshOwnerPickerProof.client.session.exchange.ts";
import { hydrated } from "./sshOwnerPickerProof.client.session.storage.ts";
import {
  isInteractiveOperation,
  type makeSessionTargetConnections,
} from "./sshOwnerPickerProof.client.session.targetConnection.ts";
import type { PickerProofBoundTarget } from "./sshOwnerPickerProof.client.session.types.ts";
import { makePickerProofTerminalClient } from "./sshOwnerPickerProof.client.terminal.ts";
import { makePickerProofTrustMethods } from "./sshOwnerPickerProof.client.trust.ts";
import { makePickerProofWorkspaceClient } from "./sshOwnerPickerProof.client.workspace.ts";
import type {
  PickerProofOperation,
  ProofTargetDescriptorInput,
} from "./sshOwnerPickerProof.codec.ts";
import { invalid as invalidProtocol } from "./sshOwnerPickerProof.codec.wire.ts";
import { descriptorServesTarget } from "./sshOwnerProductionTargets.ts";
import {
  isReplaySafe,
  REPAIR_KINDS,
} from "./sshOwnerPickerProof.client.session.targetGate.codes.ts";
import { isBackgroundSignal } from "./sshOwnerBackground.ts";

type Run = ReturnType<typeof createSessionExchange>["run"];

/** A caller's binding: its cancellation, and a record of what it sent (owner-loss retry). */
export interface TargetBinding {
  readonly signal?: AbortSignal | undefined;
  readonly dispatches?: DispatchRecord | undefined;
  /**
   * Background work nobody is looking at (terminal output polls, monitors, re-probes): its
   * requests never take the one sign-in prompt, which stays for the user's next action.
   */
  readonly background?: boolean | undefined;
}

/** Set when any request that is not replay-safe reached the owner pipe. */
export interface DispatchRecord {
  unsafe: boolean;
}

export interface BindTargetDeps {
  readonly states: Map<string, TargetState>;
  readonly connections: ReturnType<typeof makeSessionTargetConnections>;
  readonly admit: <T>(start: () => Promise<T>, options?: SessionQueueRunOptions) => Promise<T>;
  readonly run: Run;
  readonly ownerEpoch: () => Uint8Array;
  readonly sendPickerCancel?: SendPickerCancel;
}

export function makeBindTarget(deps: BindTargetDeps) {
  const { states, connections, admit, run, sendPickerCancel } = deps;
  /**
   * Binds one target for per-target requests. The descriptor is sent with every
   * request; the owner keeps the generation and reports it back.
   */
  return (
    descriptor: ProofTargetDescriptorInput,
    binding: TargetBinding,
  ): PickerProofBoundTarget => {
    // The caller's cancellation (Effect interruption) reaches every wait and the queue.
    const { signal, dispatches } = binding;
    // Automatic work is marked on the binding or on its signal (`sshOwnerBackground`).
    const background = binding.background === true || isBackgroundSignal(signal);
    const existing = states.get(descriptor.targetId);
    const state: TargetState = existing ?? {
      targetId: descriptor.targetId,
      generation: descriptor.generation ?? EMPTY,
    };
    state.descriptor = descriptor;
    if (descriptor.generation !== undefined && descriptor.generation.length > 0) {
      state.generation = descriptor.generation;
    }
    states.set(state.targetId, state);
    // The id the caller resolved this binding for (a prompt names it), else the descriptor's.
    const runtimeId = descriptorRuntimeId(descriptor) ?? state.targetId;
    const runBound = (
      operation: PickerProofOperation,
      beforeDispatch?: (id: Uint8Array) => void,
    ): Promise<Awaited<ReturnType<typeof run>>> =>
      connections.run(
        state.targetId,
        operation,
        async (remainingMs) => {
          try {
            return await admit(() => run(state, operation, beforeDispatch), {
              signal,
              interactive: isInteractiveOperation(operation),
              // Repair verbs (a sign-in, a trust approval, Connect) are how the user ends a
              // loss: withdrawing them for that loss would fail the user's own repair.
              group: REPAIR_KINDS.has(operation.kind) ? undefined : state.targetId,
              // The rest of the request's single deadline bounds its queue wait too.
              waitMs: remainingMs,
              // A caller retrying after an owner loss must know if anything unsafe went out.
              onDispatch: () => {
                if (dispatches && !isReplaySafe(operation)) dispatches.unsafe = true;
              },
            });
          } catch (error) {
            // A credential target without its unlocked master: the typed in-app prompt; the
            // gate shares this one prompt error with every waiter for the target.
            throw await credentialPromptFor(error, operation, runtimeId, (op) => runBound(op));
          }
        },
        signal,
        background,
      );
    const trust = async (operation: PickerProofOperation) => {
      const outcome = await runBound(operation);
      return outcome.kind === "trust" ? outcome.value : invalidProtocol();
    };
    return {
      targetId: state.targetId,
      get generation() {
        return Uint8Array.from(state.generation);
      },
      get hydratedStorage() {
        return hydrated(state.snapshot);
      },
      resetConnection: () => connections.reset(state.targetId),
      ...makePickerProofTerminalClient(
        (operation) => runBound(operation),
        () => ({
          ownerEpoch: Uint8Array.from(deps.ownerEpoch()),
          targetGeneration: Uint8Array.from(state.generation),
        }),
      ),
      ...makePickerProofTrustMethods(trust),
      async connect() {
        const outcome = await runBound({ kind: "connect" });
        return outcome.kind === "connection" ? outcome.value : invalidProtocol();
      },
      async disconnect() {
        const outcome = await runBound({ kind: "disconnect" });
        return outcome.kind === "connection" ? outcome.value : invalidProtocol();
      },
      ...makePickerProofListClient(state.targetId, runBound, sendPickerCancel),
      ...makePickerProofHealthClient(
        state.targetId,
        (beforeDispatch) => runBound({ kind: "proofSampleHealth" }, beforeDispatch),
        sendPickerCancel,
      ),
      ...makePickerProofProductionProxyClient(runBound),
      // W2 T-files: workspace file verbs queue behind the in-flight exchange too. Every
      // runtime id the descriptor serves is this target, as the production lookup matched
      // it: `ssh:<alias>`, or a structured password id whose host is the alias.
      ...makePickerProofWorkspaceClient(
        (id) => id === state.targetId || descriptorServesTarget(descriptor, id),
        runBound,
        sendPickerCancel,
      ),
    };
  };
}
