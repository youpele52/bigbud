import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  ProjectId,
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationThread,
  type RuntimeMode,
  type ServerProvider,
} from "@bigbud/contracts";
import { Effect, Option, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { ProviderRegistryShape } from "../../provider/Services/ProviderRegistry.ts";
import { normalizeLegacyModeCommand } from "../Normalizer.providerModes.ts";
import {
  getOrchestrationThread,
  OrchestrationEngineService,
} from "../Services/OrchestrationEngine.ts";
import { seedAccessGroups } from "../threadAccess.groups.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import { makeChildAccessSyncHandler } from "./ChildAccessSyncReactor.events.ts";
import { createRuntime } from "./OrchestrationEngine.test.runtime.ts";

export const createdAt = "2026-12-22T08:00:00.000Z";
export const projectId = ProjectId.make("project-access");

const PROVIDERS = ["codex", "claudeAgent", "muse"] as const;
type TestProvider = (typeof PROVIDERS)[number];

const MODELS: Record<TestProvider, string> = {
  codex: "gpt-5-codex",
  claudeAgent: "claude-sonnet-4-6",
  muse: "muse-1",
};

/** Publishes each provider's seed groups, as a registry does before live discovery. */
export const testRegistry = {
  getProviders: Effect.succeed(
    PROVIDERS.map(
      (provider) =>
        ({ provider, modeGroups: seedAccessGroups(provider) }) as unknown as ServerProvider,
    ),
  ),
} as unknown as ProviderRegistryShape;

/** Fixture instances share a database across restarts; their command IDs must not collide. */
let fixtureCount = 0;

export async function makeAccessFixture(dbPath: string) {
  const instance = ++fixtureCount;
  const runtime = createRuntime(dbPath);
  const run = <A, E>(
    effect: Effect.Effect<A, E, OrchestrationEngineService | SqlClient.SqlClient>,
  ) => runtime.runPromise(effect as Effect.Effect<A, E, never>);
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const sql = await runtime.runPromise(Effect.service(SqlClient.SqlClient));
  const handler = makeChildAccessSyncHandler({ engine, sql, registry: Option.some(testRegistry) });
  let cursor = 0;
  let commandCount = 0;

  const dispatch = (command: OrchestrationCommand) => run(engine.dispatch(command));

  /** Feeds every new event to the handler until it dispatches nothing more. */
  const pump = async () => {
    const seen: OrchestrationEvent[] = [];
    for (;;) {
      const events = Array.from(
        await run(Stream.runCollect(engine.readEvents(cursor))),
      ) as ReadonlyArray<OrchestrationEvent>;
      if (events.length === 0) return seen;
      for (const event of events) {
        cursor = event.sequence;
        seen.push(event);
        await run(handler.handleEvent(event));
      }
    }
  };

  /** Starts handling at the next event, as a restarted reactor's subscription does. */
  const skipHistory = async () => {
    for (const event of await run(Stream.runCollect(engine.readEvents(cursor)))) {
      cursor = event.sequence;
    }
  };

  const thread = async (id: string): Promise<OrchestrationThread> => {
    const found = await run(getOrchestrationThread(engine, ThreadId.make(id)));
    if (!found) throw new Error(`missing thread ${id}`);
    return found;
  };

  const createThread = (
    id: string,
    input: { provider?: TestProvider; parent?: string; runtimeMode?: RuntimeMode } = {},
  ) => {
    const provider = input.provider ?? "codex";
    return dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create-${id}`),
      threadId: ThreadId.make(id),
      projectId,
      title: id,
      modelSelection: { provider, model: MODELS[provider] } as never,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: input.runtimeMode ?? "full-access",
      branch: null,
      worktreePath: null,
      ...(input.parent
        ? {
            parentThread: { threadId: ThreadId.make(input.parent), title: input.parent, projectId },
          }
        : {}),
      createdAt,
    });
  };

  /** A user's Access change, through the same normaliser the WebSocket path uses. */
  const userSetAccess = async (id: string, runtimeMode: RuntimeMode) => {
    const command = await runtime.runPromise(
      normalizeLegacyModeCommand({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make(`user-access-${instance}-${++commandCount}`),
        threadId: ThreadId.make(id),
        runtimeMode,
        createdAt,
      }).pipe(
        Effect.provideService(ProviderRegistry, testRegistry),
        Effect.provideService(OrchestrationEngineService, engine),
      ),
    );
    await dispatch(command as OrchestrationCommand);
  };

  /** A user's Chat/Plan toggle, through the same normaliser the WebSocket path uses. */
  const userSetInteraction = async (id: string, interactionMode: "default" | "plan") => {
    const command = await runtime.runPromise(
      normalizeLegacyModeCommand({
        type: "thread.interaction-mode.set",
        commandId: CommandId.make(`user-interaction-${instance}-${++commandCount}`),
        threadId: ThreadId.make(id),
        interactionMode,
        createdAt,
      }).pipe(
        Effect.provideService(ProviderRegistry, testRegistry),
        Effect.provideService(OrchestrationEngineService, engine),
      ),
    );
    await dispatch(command as OrchestrationCommand);
  };

  const setSession = (id: string, status: "running" | "ready", activeTurnId: string | null) =>
    dispatch({
      type: "thread.session.set",
      commandId: CommandId.make(`session-${id}-${instance}-${++commandCount}`),
      threadId: ThreadId.make(id),
      session: {
        threadId: ThreadId.make(id),
        status,
        providerName: "codex",
        runtimeMode: "full-access",
        activeTurnId: activeTurnId as never,
        lastError: null,
        updatedAt: createdAt,
      },
      createdAt,
    });

  await dispatch({
    type: "project.create",
    commandId: CommandId.make("create-project"),
    projectId,
    title: "Access",
    workspaceRoot: null,
    defaultModelSelection: { provider: "codex", model: MODELS.codex },
    createdAt,
  });

  return {
    runtime,
    engine,
    sql,
    handler,
    run,
    dispatch,
    pump,
    skipHistory,
    thread,
    createThread,
    userSetAccess,
    userSetInteraction,
    setSession,
    dispose: () => runtime.dispose(),
  };
}

export type AccessFixture = Awaited<ReturnType<typeof makeAccessFixture>>;

/** Rewrites the history as an install from before access following: every child follows. */
export async function forgetAccessSources(f: AccessFixture) {
  await f.run(f.sql`
    UPDATE orchestration_events SET payload_json = json_remove(payload_json, '$.accessSource')
    WHERE event_type IN ('thread.runtime-mode-set', 'thread.provider-modes-set')
  `);
  await f.run(f.sql`UPDATE projection_threads SET access_follows_parent = 1`);
}

export const accessSyncEvents = (events: ReadonlyArray<OrchestrationEvent>) =>
  events.filter(
    (event) =>
      event.commandId?.startsWith("server:access-sync:") &&
      event.type !== "thread.activity-appended",
  );

export const activityKinds = (thread: OrchestrationThread) =>
  thread.activities.map((activity) => activity.kind);

/** The access the latest requested turn of a thread runs at. */
export const lastTurnStartModes = (events: ReadonlyArray<OrchestrationEvent>, threadId: string) =>
  events.findLast(
    (event): event is Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }> =>
      event.type === "thread.turn-start-requested" && event.aggregateId === threadId,
  )?.payload;
