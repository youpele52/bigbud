import { verificationInputs } from "./WorkspaceVerification.inputs.ts";
import type { WorkspaceReaderConnection } from "./WorkspaceAgentReader.ts";
import { supportsWorkspacePublication } from "./WorkspaceOwner.receipt.ts";
import { createDigest, publishingBinding } from "./WorkspacePublication.ts";
import { supportedCheck, verifyWorkspaceFile } from "./WorkspaceVerification.ts";
import { missingPolicy, workspacePolicyGate, type WorkspacePolicy } from "./WorkspacePolicy.ts";
import { makeWorkspaceDiscovery, scopedOperation } from "./WorkspaceDiscovery.ts";
import {
  makeWorkspaceReplay,
  invocationDigest,
  response,
  expired,
  unavailable,
} from "./WorkspaceReplay.ts";
import { stageWorkspaceProposal, removeWorkspaceProposal } from "./WorkspaceProposal.ts";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import * as Effect from "effect/Effect";
import { createCodexDestinationAdmission } from "../codex/codexAppServerManager.destination.ts";
import type { CodexDestinationDispatcher } from "../orchestration-tools/codexThreadDynamicTools.destination.ts";
import type { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import {
  executeWorkspaceOwner,
  type WorkspaceOwnerLease,
  type WorkspaceOwnerOperation,
} from "./WorkspaceOwner.ts";
import type { WorkspaceFileAdmission } from "./WorkspaceRequest.ts";
import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { Binding, Grant } from "./WorkspaceTaskAccess.types.ts";

export interface WorkspaceFileServices {
  readonly issue?: typeof createCodexDestinationAdmission | undefined;
  readonly current?: (id: string) => WorkspaceReaderConnection | undefined;
  readonly workerAdmission?: ReturnType<typeof createCodexDestinationAdmission>;
  readonly policy?: WorkspacePolicy;
  readonly access: typeof WorkspaceTaskAccess.Service;
  readonly resolver: typeof WorkspaceDestinationResolver.Service;
  /** Trusted owner pins the exact leaf, checks scope before opening and again at publication. */
  readonly withLease: (
    grant: Grant,
    binding: Binding,
    signal: AbortSignal,
    use: (lease: WorkspaceOwnerLease) => Promise<Awaited<ReturnType<typeof executeWorkspaceOwner>>>,
  ) => Promise<Awaited<ReturnType<typeof executeWorkspaceOwner>>>;
}

// Deliberately not advertised on the ordinary Codex runtime. The host must qualify
// the native sandbox and supply the scoped owner before installing this dispatcher.
export function makeWorkspaceFileDispatcher(
  admitted: WorkspaceFileAdmission,
  services: WorkspaceFileServices,
) {
  const { task, turnId, sessionEpoch, handle, selected } = admitted;
  const { access, resolver } = services;
  const admission =
    services.workerAdmission ??
    (services.issue ?? createCodexDestinationAdmission)({
      backendId: task.backendId,
      threadId: ThreadId.make(task.threadId),
      sessionEpoch: Number(sessionEpoch),
      orchestrationTurnId: turnId,
      grantRevision: task.revision,
    });
  let acknowledged: Promise<Binding> | undefined;
  const readVersions = new Map<string, string>();
  const policy = workspacePolicyGate(task.grants, services.policy);
  const discovery = makeWorkspaceDiscovery(selected, task.grants, !!services.workerAdmission);
  const verifiedInput = verificationInputs(services, selected, discovery, readVersions);
  const replay = makeWorkspaceReplay(admission.signal);
  admission.signal.addEventListener(
    "abort",
    () => {
      readVersions.clear();
      discovery.clear();
      policy.clear();
    },
    { once: true },
  );
  const dispatch: CodexDestinationDispatcher = async (token, call) => {
    const { native, signal } = admission;
    if (token !== admission || !native || signal.aborted || call.tool === "destination_copy")
      return unavailable();
    const { destinationId, expected, replacement, content, literal, check } = call.arguments;
    if (call.tool === "destination_search" && (!literal || Buffer.byteLength(literal) > 1024))
      return unavailable();
    if (call.tool === "destination_check" && !supportedCheck(check ?? "")) return unavailable();
    const creating = call.tool === "destination_create";
    const listing = call.tool === "destination_list";
    if (creating && (typeof content !== "string" || Buffer.byteLength(content) > 524288))
      return unavailable();
    const discovered = destinationId ? discovery.get(destinationId) : undefined;
    const selection = discovered ?? selected.find((item) => item.destination.id === destinationId);
    if (
      !selection ||
      (call.tool !== "destination_metadata" &&
        (selection.destination.scope === "subtree") !== listing)
    )
      return unavailable();
    const { destination, request } = selection;
    const { owner } = destination;
    const editing = call.tool === "destination_edit";
    const proposing = call.tool === "destination_propose";
    if (
      (editing || proposing) &&
      (!expected ||
        expected.length > 512 ||
        replacement === undefined ||
        Buffer.byteLength(replacement) > 524288)
    )
      return unavailable();
    const requested = {
      destination,
      operation: listing
        ? "list"
        : proposing
          ? "propose"
          : creating
            ? "create"
            : destination.scope === "subtree"
              ? "metadata"
              : editing
                ? "edit"
                : "inspect",
    };
    const grant = discovered ? scopedOperation(discovered, requested.operation) : requested;
    if (!grant) return unavailable();
    const key = {
      backendId: task.backendId,
      threadId: task.threadId,
      taskId: task.taskId,
      revision: task.revision,
      sessionEpoch,
      turnId,
      handle,
      ...native,
    };
    acknowledged ??= Effect.runPromise(access.bind(key)).then(() => key);
    let inFlight = false;
    try {
      const binding = await acknowledged;
      await Effect.runPromise(access.authorize(binding, grant));
      if (signal.aborted) return unavailable();
      const invocationId = JSON.stringify([turnId, call.requestId]);
      const digest = invocationDigest(call);
      return await replay(invocationId, digest, async () => {
        try {
          if (proposing && (!expected || readVersions.get(destination.id) !== expected)) {
            return response(false, {
              status: "read-required",
              message: "Read this destination first and supply its returned version.",
            });
          }
          for (let ancestor = discovered?.parent; ancestor; ancestor = ancestor.parent) {
            const check = await Effect.runPromise(
              resolver.revalidate(ancestor.request, ancestor.destination),
            );
            if (check.status !== "resolved" || signal.aborted) return unavailable();
          }
          if (call.tool === "destination_metadata") {
            const current = await Effect.runPromise(resolver.revalidate(request, destination));
            if (current.status !== "resolved" || signal.aborted) return unavailable();
            return response(true, {
              destinationId,
              host: owner.hostIdentity,
              root: destination.canonicalRoot,
              entry: destination.suffix,
            });
          }
          if (proposing || editing || creating) {
            for (const { path, id } of policy.requirements(destination, discovered)) {
              const pause = () => {
                if (proposing) removeWorkspaceProposal(access, task, destination.id);
                return response(false, {
                  status: "policy-required",
                  source: path,
                  destinationId: id,
                  message: id
                    ? "Read this instruction source with destination_read before changes. If unavailable, ask the user for this source only."
                    : missingPolicy(path),
                });
              };
              if (!id || !(await verifiedInput(id, binding, signal).catch(() => undefined)))
                return pause();
            }
          }
          const operation: WorkspaceOwnerOperation = listing
            ? { kind: "list", maxEntries: 256 }
            : creating
              ? { kind: "create", bytes: Buffer.from(content!) }
              : editing
                ? { kind: "replace", expectedVersion: expected!, bytes: Buffer.from(replacement!) }
                : { kind: "read", maxBytes: 524288 };
          const invocation = {
            ...binding,
            grant,
            invocationId,
            digest: operation.kind === "create" ? createDigest(digest, operation.bytes) : digest,
          };
          const liveOwner = creating && services.current?.(owner.executionTargetId);
          const ownerBinding =
            liveOwner && supportsWorkspacePublication(liveOwner.connection)
              ? publishingBinding(binding, invocation, access, liveOwner)
              : binding;
          const prior = await Effect.runPromise(access.reserve(invocation));
          if (prior.status === "succeeded" && !editing && !creating) return expired();
          if (prior.status !== "reserved")
            return response(prior.status === "succeeded" && (editing || creating), {
              status: prior.status,
              replay: true,
              version: prior.resultId,
            });
          // A successful create changes the leaf. Consult the receipt first, but always
          // revalidate the original absence and pinned parent before a fresh dispatch.
          const current = await Effect.runPromise(resolver.revalidate(request, destination));
          if (current.status !== "resolved" || signal.aborted) {
            if (proposing) {
              readVersions.delete(destination.id);
              removeWorkspaceProposal(access, task, destination.id);
            }
            await Effect.runPromise(access.settle(invocation, "failed"));
            if (current.status === "offline" && !signal.aborted)
              await Effect.runPromise(access.transition(task, "suspended"));
            return unavailable();
          }
          const dispatchSignal = await Effect.runPromise(access.dispatch(invocation));
          const lifetime = AbortSignal.any([signal, dispatchSignal]);
          inFlight = true;
          // The proposal grant permits no filesystem mutation. Independently authorize
          // a bounded reread so a stale model version cannot generate a misleading diff.
          const ownerGrant = proposing
            ? discovered
              ? scopedOperation(discovered, "inspect")!
              : { destination, operation: "inspect" }
            : grant;
          const result = await services
            .withLease(ownerGrant, ownerBinding, lifetime, async (lease) => {
              const pinned = lease.binding;
              if (
                (owner.executionTargetId === "local") !== (pinned.backend === "local") ||
                pinned.hostId !== owner.hostIdentity ||
                pinned.accountId !== owner.accountIdentity ||
                pinned.generation !== owner.bindingRevision ||
                pinned.revision !== destination.revision ||
                pinned.taskRevision !== task.revision ||
                pinned.rootIdentity !== destination.rootIdentity ||
                pinned.canonicalRoot !== destination.canonicalRoot ||
                pinned.relativePath !== destination.suffix.join("/")
              )
                return { kind: "denied", reason: "stale" };
              await Effect.runPromise(access.authorize(binding, ownerGrant));
              return executeWorkspaceOwner(lease, pinned, operation, lifetime);
            })
            .catch(() => ({ kind: "outcome-unknown" as const }));
          if (proposing) {
            let staged: boolean | "capacity" = false;
            try {
              await Effect.runPromise(access.authorize(binding, grant));
              if (!lifetime.aborted && result.kind === "read" && result.version === expected) {
                staged = stageWorkspaceProposal(
                  access,
                  task,
                  grant,
                  result.version,
                  result.bytes,
                  replacement!,
                );
              }
            } finally {
              if (staged === false) {
                readVersions.delete(destination.id);
                removeWorkspaceProposal(access, task, destination.id);
              }
              await Effect.runPromise(
                access.settle(invocation, staged === true ? "succeeded" : "failed"),
              );
            }
            if (staged === "capacity")
              return response(false, {
                status: "capacity",
                originalModified: false,
                message:
                  "The preview limit has been reached. Finish reviewing or revoke other tasks before submitting more previews.",
              });
            return staged
              ? response(true, {
                  status: "proposed",
                  originalModified: false,
                  message: "Review the proposed diff in Workspace access. No file was written.",
                })
              : response(false, {
                  status: "conflict",
                  originalModified: false,
                  message: "Read the latest file before proposing a different bounded UTF-8 edit.",
                });
          }
          let text: string | undefined;
          if (result.kind === "read" && call.tool === "destination_read") {
            try {
              text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
                result.bytes,
              );
            } catch {
              await Effect.runPromise(access.settle(invocation, "failed"));
              return response(false, { status: "failed", reason: "invalid-utf8" });
            }
          }
          if (result.kind === "read" && call.tool === "destination_check") {
            const authorize = () => Effect.runPromise(access.authorize(binding, grant));
            const checked = await authorize()
              .then(() =>
                verifyWorkspaceFile({
                  access,
                  task,
                  destinationId: destination.id,
                  check: check!,
                  fileName: destination.suffix[0] ?? "",
                  dependency: (id) => verifiedInput(id, binding, lifetime, destination),
                  signal: lifetime,
                  read: result,
                  authorize,
                }),
              )
              .catch(unavailable);
            await Effect.runPromise(
              access.settle(invocation, checked.success ? "succeeded" : "failed", result.version),
            );
            await authorize();
            return lifetime.aborted ? unavailable() : checked;
          }
          const status =
            result.kind === "outcome-unknown"
              ? "unknown"
              : result.kind === "denied"
                ? "failed"
                : "succeeded";
          await Effect.runPromise(
            access.settle(invocation, status, "version" in result ? result.version : null),
          );
          if (result.kind === "list") {
            await Effect.runPromise(access.authorize(binding, grant));
            if (lifetime.aborted) return unavailable();
            const entries = result.entries.map((entry) => ({
              name: entry.name,
              kind: entry.kind,
              ...(discovered ? { destinationId: discovery.discover(discovered, entry) } : {}),
            }));
            if (discovered) policy.listed(discovered, entries, result.truncated);
            return response(true, { status, entries, truncated: result.truncated });
          }
          if (result.kind === "read") {
            await Effect.runPromise(access.authorize(binding, grant));
            if (signal.aborted) return unavailable();
            if (call.tool === "destination_search") {
              const offset = Buffer.from(result.bytes).indexOf(literal!);
              return response(true, { status, byteOffset: offset === -1 ? null : offset });
            }
            readVersions.set(destination.id, result.version);
            return response(true, { status, version: result.version, text });
          }
          return response(status === "succeeded", result);
        } catch {
          return inFlight && (editing || creating)
            ? response(false, {
                status: "unknown",
                message: "Check the destination before retrying.",
              })
            : unavailable();
        }
      });
    } catch {
      return unavailable();
    }
  };
  return {
    admission,
    dispatch,
    revoke: () => {
      admission.revoke();
      return Effect.runPromise(access.revoke(task));
    },
  };
}
