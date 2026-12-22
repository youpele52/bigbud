import type { ServerProvider } from "@bigbud/contracts";
import type { MaintenancePolicy } from "@bigbud/contracts/server/maintenance.ts";
import * as Effect from "effect/Effect";
import * as Sql from "effect/sql/SqlClient";
import type { SqlClient } from "effect/sql/SqlClient";
import { assert } from "vitest";
import { makeToolUpdateGate } from "../command-admission/ToolUpdateGate.ts";
import delivery from "../persistence/Migrations/195_MaintenanceDelivery.ts";
import repair from "../persistence/Migrations/196_Repair.ts";
import streams from "../persistence/Migrations/198_DeliveryStreams.ts";
import operations from "../persistence/Migrations/217_MaintenanceOperations.ts";
import repairThreads from "../persistence/Migrations/218_MaintenanceRepairThreads.ts";
import commands from "../persistence/Migrations/219_MaintenanceCommands.ts";
import { maintenanceEvents } from "./events.ts";
import { checkExternal } from "./external.ts";
import { program, type Installation } from "./inventory.ts";
import type { Owner } from "./owner.ts";
import { maintenancePolicy } from "./policy.ts";
import { operationHandler, startOperation } from "./update/Operation.ts";
import { operationStore } from "./update/Operation.store.ts";
import type { Candidate, InstallationProof, StepFailure, StepKind } from "./worker.ts";

export const migrateMaintenance = Effect.gen(function* () {
  yield* delivery;
  yield* repair;
  yield* streams;
  yield* operations;
  yield* repairThreads;
  yield* commands;
});

export const proof = (patch: Partial<InstallationProof> = {}): InstallationProof => ({
  installation_id: "codex",
  tool: "codex",
  installer: "homebrew_cask",
  launcher_path: "/opt/homebrew/bin/codex",
  canonical_target: "/opt/homebrew/Caskroom/codex/1.0.0/codex",
  observed_version: "1.0.0",
  package_id: "codex",
  manager_path: "/opt/homebrew/bin/brew",
  manager_identity: "brew",
  source: "homebrew/cask",
  scope: null,
  prefix: "/opt/homebrew",
  channel: "stable",
  pinned: false,
  ownership_proof: "owned",
  evidence_digest: "before",
  update_style: "in_place",
  ...patch,
});
export const candidate = (patch: Partial<Candidate> = {}): Candidate => ({
  version: "2.0.0",
  digest: "d".repeat(64),
  source: "homebrew/cask",
  channel: "stable",
  compatible: true,
  pinned: false,
  exact_package_id: "codex",
  ...patch,
});

type Answer = { result?: unknown; failure?: Partial<StepFailure>; state?: string };
const defaults: Record<StepKind, Answer> = {
  refresh: { result: {} },
  preview: {
    result: {
      changes: [{ name: "codex", from: "1.0.0", to: "2.0.0", kind: "requested" }],
      services: [],
      services_shared: false,
      digest: "list",
      keeps_old_copy: true,
    },
  },
  snapshot: { result: { kept: "copy" } },
  install: { result: {} },
  verify: { result: { version: "2.0.0", newer_than_approved: false, proof: proof() } },
  restart_service: { result: { status: "restarted", version: null } },
  restore: { result: { version: "1.0.0" } },
};

const reply = (kind: string, data: unknown) => ({ owner_generation: 1, outcome: { kind, data } });
const absent = (id: string) => ({
  operation_id: id,
  step: null,
  attempt: 0,
  state: "absent",
  started_at_ms: null,
  result: null,
  failure: null,
});

/** Stands in for both native workers, including the journal that outlives the server. */
export function fakeWorker() {
  const answers: Record<StepKind, Answer> = { ...defaults };
  const started: StepKind[] = [];
  const journal = new Map<string, Record<string, unknown>>();
  const state = {
    identified: proof() as InstallationProof | null,
    offered: candidate() as Candidate | null,
    processes: [] as { pid: number; start_time: number; class: string; name: string }[],
    confirmed: true,
  };
  const request = async (message: Record<string, unknown>) => {
    const input = message.input as Record<string, any>;
    switch (message.action) {
      case "identify":
        return reply("identified", {
          proof: state.identified,
          reason_code: state.identified ? null : "unknown_installer",
          update_enabled: true,
          auto_install_enabled: true,
          installer_label: "Homebrew",
          command: ["brew", "upgrade", "--cask", "codex"],
          release_url: null,
          release_format: null,
        });
      case "offer":
        return reply("offered", {
          status: state.offered ? "available" : "current",
          candidate: state.offered,
          reason_code: null,
        });
      case "usage":
        return reply("usage", { confirmed: state.confirmed, processes: state.processes });
      case "status":
        return reply("step", journal.get(input.operation_id) ?? absent(input.operation_id));
      case "begin": {
        const kind = input.step.kind as StepKind;
        started.push(kind);
        const answer = answers[kind];
        const failure = answer.failure
          ? {
              code: "failed",
              stage: kind,
              exit_code: 1,
              output: null,
              truncated: false,
              ...answer.failure,
            }
          : null;
        journal.set(input.operation_id, {
          operation_id: input.operation_id,
          step: kind,
          attempt: input.attempt,
          state: answer.state ?? (failure ? "failed" : "succeeded"),
          started_at_ms: 1,
          result: failure ? null : (answer.result ?? null),
          failure,
        });
        return reply("step", journal.get(input.operation_id));
      }
      case "acknowledge":
        return reply("acknowledged", {});
      default:
        return reply("network_cost", false);
    }
  };
  /** What a step's process did after the server last looked. */
  const settle = (id: string, answer: Answer) => {
    const current = journal.get(id);
    if (current) journal.set(id, { ...current, state: "succeeded", ...answer });
  };
  return { request, answers, started, journal, state, settle };
}

export const readyProvider = (provider: string, patch: Partial<ServerProvider> = {}) =>
  ({
    provider,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [],
    version: null,
    ...patch,
  }) as unknown as ServerProvider;

export function fakeOwner(sql: SqlClient, patch: Record<string, unknown> = {}) {
  const worker = fakeWorker();
  const toolUpdates = makeToolUpdateGate();
  const threads: Record<string, unknown>[] = [];
  const sessions: Record<string, unknown>[] = [];
  const providers = [readyProvider("codex"), readyProvider("claudeAgent")];
  const dispatched: Record<string, unknown>[] = [];
  const owner = {
    sql,
    events: maintenanceEvents(sql),
    policy: maintenancePolicy(sql),
    external: new Map(),
    request: worker.request,
    installer: worker.request,
    toolUpdates,
    restartCliProxy: async () => "not_owned" as const,
    desktop: { facts: () => ({ online: true, battery: false, metered: false }) },
    registry: { getProviders: Effect.succeed(providers), refresh: () => Effect.succeed(providers) },
    serverSettings: {
      getSettings: Effect.succeed({ defaultAgentAccess: "full-access", providerModeDefaults: {} }),
    },
    orchestrationEngine: {
      getReadModel: () => Effect.succeed({ threads, projects: [{ id: "__chats__" }] }),
      dispatch: (command: Record<string, unknown>) =>
        Effect.sync(() => {
          dispatched.push(command);
          return { sequence: dispatched.length };
        }),
    },
    providerService: {
      listSessions: () => Effect.succeed(sessions),
      getCapabilities: () => Effect.succeed({}),
      stopSession: ({ threadId }: { threadId: string }) =>
        Effect.sync(() => {
          sessions.splice(0, sessions.length, ...sessions.filter((s) => s.threadId !== threadId));
        }),
    },
    ...patch,
  } as unknown as Owner;
  return { owner, worker, toolUpdates, threads, sessions, providers, dispatched };
}

export const codexRow = (): Installation => ({
  evidence: "",
  program: program("codex", "Codex", { path: "/opt/homebrew/bin/codex", installed: "1.0.0" }),
});

export const setPolicy = Effect.fn("setPolicy")(function* (
  owner: Owner,
  patch: Partial<MaintenancePolicy>,
) {
  const { revision, policy } = yield* owner.policy.read;
  yield* owner.policy.write(revision, { ...policy, ...patch });
});

/** One update of Codex, driven by hand instead of by the delivery dispatcher. */
export const setupOperation = Effect.fn("setupOperation")(function* (manual = true) {
  yield* migrateMaintenance;
  const sql = yield* Sql.SqlClient;
  const fake = fakeOwner(sql);
  const row = codexRow();
  yield* Effect.promise(() => checkExternal(fake.owner, row, true));
  fake.owner.external.set("codex", row);
  yield* Effect.promise(() => startOperation(fake.owner, row, manual));
  const current = Effect.gen(function* () {
    const [found] = yield* sql<{ id: string }>`SELECT id FROM maintenance_operations
      ORDER BY created DESC,rowid DESC LIMIT 1`;
    return (yield* operationStore(sql).load(found!.id))!;
  });
  const handler = operationHandler(fake.owner);
  const deliver = Effect.gen(function* () {
    const { id } = yield* current;
    const job = { id: `operation:${id}`, payload: JSON.stringify({ id }) } as never;
    return yield* Effect.promise(() => handler(job, async () => true));
  });
  /** Delivers until the update reaches one of these states. */
  const until = Effect.fn("until")(function* (...states: string[]) {
    for (let n = 0; n < 30; n++) {
      if (states.includes((yield* current).state)) return;
      yield* deliver;
    }
    assert.include(states, (yield* current).state);
  });
  return { ...fake, sql, row, current, deliver, until };
});
