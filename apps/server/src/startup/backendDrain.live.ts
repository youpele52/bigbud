import { version } from "../../package.json" with { type: "json" };
import type { BackendDrainTrigger } from "@bigbud/shared/backendDrain.client";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { LEGACY_RETIREMENT_PROFILE_SCOPE } from "../persistence/Layers/LegacyRetirement.ts";
import { commitOwnerBuildRetirement } from "../persistence/Layers/OwnerBuildRetirement.ts";
import { TerminalManager } from "../terminal/Services/Manager.ts";
import { OwnershipShutdown } from "./ownershipShutdown.ts";
import { armBackendDrainExit } from "./backendDrain.exit.ts";
import { closeSshOwnerForDrain, type OwnerDrainReport } from "./backendDrain.owner.ts";
import { registerBackendDrainHandler, type BackendDrainHandler } from "./backendDrain.handler.ts";
import { requestBackendDrainConsent, type BackendDrainDecision } from "./backendDrain.consent.ts";
import {
  runLegacyDrain,
  type LegacyDrainChoice,
  type LegacyDrainPane,
} from "../ssh/sshLegacyDrain.ts";
import { getPeerCoordinator } from "../peer-orchestration/peerCoordinator.layer.ts";
import { stopAllSshMonitorTargets } from "../ssh/sshMonitor.connections.ts";
import {
  ProviderService,
  type ProviderServiceShape,
} from "../provider/Services/ProviderService.ts";
import {
  registerBackendDrainStop,
  runBackendDrainStopStep,
  type BackendDrainStopReport,
} from "./backendDrain.stops.ts";

/** Stops every live provider session; a failed stop fails the drain's stop phase. */
export const stopProviderSessions = (service: ProviderServiceShape) =>
  service.listSessions().pipe(
    Effect.flatMap((sessions) =>
      Effect.forEach(sessions, (session) => service.stopSession({ threadId: session.threadId }), {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.as(sessions.length)),
    ),
  );

const registerProviderDrainStop = (service: ProviderServiceShape) =>
  registerBackendDrainStop("providers", () => Effect.runPromise(stopProviderSessions(service)));

export interface LiveBackendDrainDeps {
  readonly profileScope: string;
  readonly artifactId: string;
  readonly listPanes: () => Effect.Effect<ReadonlyArray<LegacyDrainPane>>;
  readonly closePane: (pane: LegacyDrainPane) => Effect.Effect<void, Error>;
  /** Real stop effects; a `BackendDrainStopReport` result is reported in the response. */
  readonly stopMonitors: Effect.Effect<unknown, Error>;
  readonly stopRelays: Effect.Effect<unknown, Error>;
  readonly stopProviders: Effect.Effect<unknown, Error>;
  /** The SSH owner's masters (and leases, when reported) closed before the lock release. */
  readonly closeOwnedMasters: Effect.Effect<
    Omit<OwnerDrainReport, "leases"> & { readonly leases?: number },
    Error
  >;
  /** `owner` is the owner step's own report; absent when the drain closed no owner. */
  readonly commit: (input: {
    readonly profileScope: string;
    readonly artifactId: string;
    readonly decision: LegacyDrainChoice;
    readonly drainedLeases: ReadonlyArray<string>;
    readonly pendingItems: ReadonlyArray<string>;
    readonly owner?: OwnerDrainReport | undefined;
    /** The upgrade entry that asked for this drain (absent on the wire = the CLI). */
    readonly trigger: BackendDrainTrigger;
  }) => Effect.Effect<"committed" | "already-retired" | "conflict" | void, Error>;
  readonly releaseLock: Effect.Effect<void, Error>;
  /** Drains coordinator followers through the real peer coordinator; 0 when none. */
  readonly drainFollowers?: (() => Effect.Effect<number, Error>) | undefined;
  readonly consentTimeoutMs?: number;
}

const asError = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)));

/** Tagged drain errors carry their text in `detail`; never answer an empty message. */
const drainFailureMessage = (cause: unknown) => {
  const detail = (cause as { readonly detail?: unknown } | null)?.detail;
  const message = typeof detail === "string" && detail.length > 0 ? detail : asError(cause).message;
  return (message.length > 0 ? message : "The backend drain failed.").slice(0, 500);
};

const isStopReport = (value: unknown): value is BackendDrainStopReport =>
  typeof value === "object" && value !== null && "step" in value && "stopped" in value;

const choiceFromDecision = (decision: BackendDrainDecision): LegacyDrainChoice | undefined =>
  decision.kind === "proceed" ? decision.choice : undefined;

/**
 * Builds the registered handler. The UI consent snapshot is published before
 * any stop, close, master exit or transaction; cancel/timeout returns before
 * the core is called. A non-interactive request skips the snapshot only when the
 * CLI recorded `--i-have-saved-my-work`.
 */
export function makeLiveBackendDrainHandler(deps: LiveBackendDrainDeps): BackendDrainHandler {
  let running = false;
  return async (request) => {
    if (request.artifactId !== deps.artifactId)
      return { v: 1, ok: true, status: "unknown-artifact" };
    if (running) return { v: 1, ok: true, status: "busy" };
    running = true;
    const stops: BackendDrainStopReport[] = [];
    let owner: { masters: number; leases: number; attachCleared?: boolean } | undefined;
    let ownerReport: OwnerDrainReport | undefined;
    const reported = (stop: Effect.Effect<unknown, Error>) =>
      stop.pipe(
        Effect.tap((result) => Effect.sync(() => isStopReport(result) && stops.push(result))),
        Effect.asVoid,
      );
    try {
      if (deps.drainFollowers) await Effect.runPromise(deps.drainFollowers());
      const panes = await Effect.runPromise(deps.listPanes());
      let choice: LegacyDrainChoice = "drain-now";
      if (request.consent === "ui") {
        const decision = await Effect.runPromise(
          requestBackendDrainConsent({
            panes,
            // Never outlive the caller's wait: a late decision after the client gave up
            // must not drain an upgrade that was already reported as not started.
            timeoutMs: Math.min(deps.consentTimeoutMs ?? 120_000, request.waitMs),
            drainId: `drain-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
          }),
        );
        if (decision.kind === "consent-required")
          return { v: 1, ok: true, status: "consent-required" };
        if (decision.kind === "busy") return { v: 1, ok: true, status: "busy" };
        if (decision.kind === "cancelled") return { v: 1, ok: true, status: "cancelled" };
        const selected = choiceFromDecision(decision);
        if (selected) choice = selected;
      }
      const trigger = request.trigger ?? "cli-for-upgrade";
      const outcome = await Effect.runPromise(
        runLegacyDrain({
          trigger,
          profileScope: deps.profileScope,
          artifactId: deps.artifactId,
          stopMonitors: reported(deps.stopMonitors),
          stopRelays: reported(deps.stopRelays),
          stopProviders: reported(deps.stopProviders),
          listPanes: Effect.succeed(panes),
          consent: () => Effect.succeed({ kind: "proceed", choice }),
          closePane: deps.closePane,
          closeOwnedMasters: deps.closeOwnedMasters.pipe(
            Effect.tap((closed) =>
              Effect.sync(() => {
                const report: OwnerDrainReport = { ...closed, leases: closed.leases ?? 0 };
                ownerReport = report;
                // The answer carries the same counts and attach outcome as B's record.
                owner = {
                  masters: report.closed,
                  leases: report.leases,
                  ...(report.attachCleared === undefined
                    ? {}
                    : { attachCleared: report.attachCleared }),
                };
              }),
            ),
          ),
          commit: (input) => deps.commit({ ...input, owner: ownerReport, trigger }),
          releaseLock: deps.releaseLock,
          timeoutMs: 60_000,
        }),
      ).catch((cause: unknown) => {
        throw asError(cause);
      });
      return outcome.kind === "drained"
        ? { v: 1, ok: true, status: "drained", stops, ...(owner ? { owner } : {}) }
        : { v: 1, ok: true, status: "cancelled" };
    } catch (cause) {
      return {
        v: 1,
        ok: false,
        error: { code: "failed", message: drainFailureMessage(cause) },
      };
    } finally {
      running = false;
    }
  };
}

/**
 * This build runs no legacy SSH, so its drain never writes or replaces the Build A
 * marker: rewriting it under this build's artifact would conflict with A's marker
 * (blocking every later upgrade and the offline rollback) or, on a fenced profile,
 * lift the fence without the explicit drain. It commits its own B retirement record
 * (cutover §d step 1: drained leases, the owner's shutdown counts, artifact and
 * epoch) in one transaction, then checkpoints WAL before the lock is released.
 */
export const commitOwnerBuildDrain = (
  sql: SqlClient.SqlClient,
  input: Parameters<LiveBackendDrainDeps["commit"]>[0],
) =>
  commitOwnerBuildRetirement(sql, {
    profileScope: input.profileScope,
    artifactId: input.artifactId,
    decision: input.decision,
    drainedLeases: input.drainedLeases,
    trigger: input.trigger,
    ownerEpoch: input.owner?.ownerEpoch ?? "",
    owner:
      input.owner?.attachCleared === undefined
        ? undefined
        : {
            masters: input.owner.closed,
            leases: input.owner.leases,
            attachCleared: input.owner.attachCleared,
          },
  }).pipe(Effect.mapError(asError));

/** Composition layer: register under the held lock and unregister on teardown. */
export const SshLegacyDrainHandlerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const manager = yield* TerminalManager;
    const sql = yield* SqlClient.SqlClient;
    const shutdown = yield* Effect.serviceOption(OwnershipShutdown);
    const provider = yield* Effect.serviceOption(ProviderService);
    const handler = makeLiveBackendDrainHandler({
      profileScope: LEGACY_RETIREMENT_PROFILE_SCOPE,
      artifactId: `bigbud-server@${version}`,
      listPanes: () =>
        (manager.listDrainPanes?.() ?? Effect.succeed([])).pipe(
          Effect.map((panes) =>
            panes.map(
              (pane): LegacyDrainPane => ({
                paneId: `${pane.threadId}:${pane.terminalId}`,
                threadId: pane.threadId,
                threadTitle: pane.threadId,
                title: pane.terminalId,
                surface:
                  pane.surface === "direct-ssh"
                    ? "direct-ssh"
                    : pane.surface === "remote-agent"
                      ? "remote-agent"
                      : "local",
                leaseId: `${pane.threadId}:${pane.terminalId}`,
                keepMode: pane.keepMode,
              }),
            ),
          ),
        ),
      closePane: (pane) =>
        manager
          .close({ threadId: pane.threadId, terminalId: pane.paneId.split(":")[1]! })
          .pipe(Effect.mapError(asError), Effect.asVoid),
      stopMonitors: runBackendDrainStopStep("monitors"),
      stopRelays: runBackendDrainStopStep("relays"),
      stopProviders: runBackendDrainStopStep("providers"),
      // The Rust owner holds every master and lease: it closes them all and exits.
      closeOwnedMasters: closeSshOwnerForDrain(),
      commit: (input) => commitOwnerBuildDrain(sql, input),
      drainFollowers: () => {
        const coordinator = getPeerCoordinator();
        // Local mode has no peer coordinator and therefore no followers.
        if (!coordinator) return Effect.succeed(0);
        return coordinator.service.drainFollowers();
      },
      releaseLock: Option.match(shutdown, {
        onNone: () =>
          Effect.fail(
            new Error(
              "The backend has no shutdown request; the drain cannot release the lock for the upgrade.",
            ),
          ),
        onSome: (service) =>
          Effect.sync(() => {
            service.request();
            armBackendDrainExit();
          }),
      }),
    });
    const unregister = registerBackendDrainHandler(handler);
    const unregisterMonitors = registerBackendDrainStop("monitors", async () =>
      stopAllSshMonitorTargets(),
    );
    const unregisterProviders = Option.match(provider, {
      onNone: () => () => {},
      onSome: registerProviderDrainStop,
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unregister();
        unregisterMonitors();
        unregisterProviders();
      }),
    );
  }),
);
