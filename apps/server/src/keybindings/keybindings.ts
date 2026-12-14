/**
 * Keybindings - Keybinding configuration service definitions.
 *
 * Owns parsing, validation, merge, and persistence of user keybinding
 * configuration consumed by the server runtime.
 *
 * @module Keybindings
 */
import {
  KeybindingRule,
  KeybindingsConfigError,
  ResolvedKeybindingsConfig,
  type ServerConfigIssue,
} from "@bigbud/contracts";
import {
  Cache,
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  PubSub,
  Ref,
  ServiceMap,
  Scope,
  Stream,
} from "effect";
import {
  DEFAULT_KEYBINDINGS,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@bigbud/shared/keybindings/defaults";
import * as Semaphore from "effect/Semaphore";
import { ServerConfig } from "../startup/config";
import {
  compileResolvedKeybindingRule,
  compileResolvedKeybindingsConfig,
  increasesOmittedInheritedDefaults,
  mergeWithDefaultKeybindings,
  ResolvedKeybindingFromConfig,
} from "./keybindings.compiler";
import {
  makeLoadRuntimeCustomKeybindingsConfig,
  makeReadConfigExists,
  makeReadRawConfig,
  makeWriteConfigAtomically,
} from "./keybindings.persistence";
import { makeStartWatcher, makeSyncDefaultKeybindingsOnStartup } from "./keybindings.runtime";
import { makeUpsertKeybindingRule } from "./keybindings.upsert";
import {
  encodeEditableRules,
  hasKeybindingsRecoveryFile,
  keybindingsSourceRevision,
  validateEditableRules,
  writeSafeConfigEffect,
  type EditableKeybindingsSnapshot,
} from "./keybindings.edit";

export {
  compileResolvedKeybindingRule,
  compileResolvedKeybindingsConfig,
  ResolvedKeybindingFromConfig,
  ResolvedKeybindingsFromConfig,
} from "./keybindings.compiler";
export { parseKeybindingShortcut } from "./keybindings.parser";

export { DEFAULT_KEYBINDINGS };

export interface KeybindingsConfigState {
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly issues: readonly ServerConfigIssue[];
}

export interface KeybindingsChangeEvent {
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly issues: readonly ServerConfigIssue[];
}

/**
 * KeybindingsShape - Service API for keybinding configuration operations.
 */
export interface KeybindingsShape {
  readonly start: Effect.Effect<void, KeybindingsConfigError>;

  /**
   * Await keybindings runtime readiness.
   *
   * Readiness means the config directory exists, the watcher is attached, the
   * startup sync has completed, and the current snapshot has been loaded.
   */
  readonly ready: Effect.Effect<void, KeybindingsConfigError>;

  /**
   * Ensure the on-disk keybindings file exists and includes all default
   * commands so newly-added defaults are backfilled on startup.
   */
  readonly syncDefaultKeybindingsOnStartup: Effect.Effect<void, KeybindingsConfigError>;

  /**
   * Load runtime keybindings state along with non-fatal configuration issues.
   */
  readonly loadConfigState: Effect.Effect<KeybindingsConfigState, KeybindingsConfigError>;

  /**
   * Read the latest keybindings snapshot from cache/disk.
   */
  readonly getSnapshot: Effect.Effect<KeybindingsConfigState, KeybindingsConfigError>;

  /** Read strict editable source rows with a compare-and-swap revision. */
  readonly getEditableSnapshot: Effect.Effect<EditableKeybindingsSnapshot, KeybindingsConfigError>;

  /** Replace the complete ordered source rule list if its exact source revision is current. */
  readonly editRules: (input: {
    readonly revision: string;
    readonly rules: readonly KeybindingRule[];
  }) => Effect.Effect<EditableKeybindingsSnapshot, KeybindingsConfigError>;

  /**
   * Stream of keybindings config change events.
   */
  readonly streamChanges: Stream.Stream<KeybindingsChangeEvent>;
  readonly openChanges: Effect.Effect<Stream.Stream<KeybindingsChangeEvent>, never, Scope.Scope>;

  readonly upsertKeybindingRule: (
    rule: KeybindingRule,
  ) => Effect.Effect<ResolvedKeybindingsConfig, KeybindingsConfigError>;
}

/**
 * Keybindings - Service tag for keybinding configuration operations.
 */
export class Keybindings extends ServiceMap.Service<Keybindings, KeybindingsShape>()(
  "t3/keybindings",
) {}

const makeKeybindings = Effect.gen(function* () {
  const { keybindingsConfigPath } = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const upsertSemaphore = yield* Semaphore.make(1);
  const resolvedConfigCacheKey = "resolved" as const;
  const changesPubSub = yield* PubSub.sliding<KeybindingsChangeEvent>(1);
  const startedRef = yield* Ref.make(false);
  const lastGoodKeybindingsRef = yield* Ref.make<ResolvedKeybindingsConfig | undefined>(undefined);
  const startedDeferred = yield* Deferred.make<void, KeybindingsConfigError>();
  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));
  const emitChange = (configState: KeybindingsConfigState) =>
    PubSub.publish(changesPubSub, configState).pipe(Effect.asVoid);

  const readConfigExists = makeReadConfigExists(fs, keybindingsConfigPath);
  const readRawConfig = makeReadRawConfig(fs, keybindingsConfigPath);
  const loadRuntimeCustomKeybindingsConfig = makeLoadRuntimeCustomKeybindingsConfig({
    keybindingsConfigPath,
    readConfigExists,
    readRawConfig,
  });
  const writeConfigAtomically = makeWriteConfigAtomically({
    keybindingsConfigPath,
    fileSystem: fs,
    path,
  });

  const loadConfigStateFromDisk = Effect.gen(function* () {
    const { keybindings, issues } = yield* loadRuntimeCustomKeybindingsConfig();
    const resolvedKeybindings = mergeWithDefaultKeybindings(
      DEFAULT_RESOLVED_KEYBINDINGS,
      compileResolvedKeybindingsConfig(keybindings),
    );
    const lastGoodKeybindings = yield* Ref.get(lastGoodKeybindingsRef);
    if (issues.length === 0 || lastGoodKeybindings === undefined) {
      yield* Ref.set(lastGoodKeybindingsRef, resolvedKeybindings);
      return { keybindings: resolvedKeybindings, issues };
    }
    return { keybindings: lastGoodKeybindings, issues };
  });

  const resolvedConfigCache = yield* Cache.make<
    typeof resolvedConfigCacheKey,
    KeybindingsConfigState,
    KeybindingsConfigError
  >({
    capacity: 1,
    lookup: () => loadConfigStateFromDisk,
  });

  const loadConfigStateFromCacheOrDisk = Cache.get(resolvedConfigCache, resolvedConfigCacheKey);

  const invalidateResolvedConfigCache = Cache.invalidate(
    resolvedConfigCache,
    resolvedConfigCacheKey,
  );

  const serializeWrite = upsertSemaphore.withPermits(1);

  const loadEditableSource = Effect.gen(function* () {
    if (yield* hasKeybindingsRecoveryFile(keybindingsConfigPath)) {
      return yield* Effect.fail(
        new KeybindingsConfigError({
          configPath: keybindingsConfigPath,
          detail: "unresolved keybindings recovery file; compare or recover it before editing",
        }),
      );
    }
    const exists = yield* readConfigExists;
    if (!exists)
      return { revision: keybindingsSourceRevision(undefined), rules: [] as KeybindingRule[] };
    const source = yield* readRawConfig;
    const decoded = yield* Effect.try({
      try: () => JSON.parse(source) as unknown,
      catch: (cause) =>
        new KeybindingsConfigError({
          configPath: keybindingsConfigPath,
          detail: "expected JSON array",
          cause,
        }),
    });
    if (!Array.isArray(decoded)) {
      return yield* Effect.fail(
        new KeybindingsConfigError({
          configPath: keybindingsConfigPath,
          detail: "expected JSON array",
        }),
      );
    }
    const rules = yield* validateEditableRules(decoded, keybindingsConfigPath);
    if (rules.length !== decoded.length) {
      return yield* Effect.fail(
        new KeybindingsConfigError({
          configPath: keybindingsConfigPath,
          detail: "keybindings source is lossy",
        }),
      );
    }
    return { revision: keybindingsSourceRevision(source), rules: [...rules] };
  });

  const getEditableSnapshot = Effect.map(loadEditableSource, (source) => ({
    ...source,
    defaults: DEFAULT_KEYBINDINGS,
  }));

  const editRules = (input: {
    readonly revision: string;
    readonly rules: readonly KeybindingRule[];
  }) =>
    serializeWrite(
      Effect.gen(function* () {
        const source = yield* loadEditableSource;
        if (input.revision !== source.revision) {
          return yield* Effect.fail(
            new KeybindingsConfigError({
              configPath: keybindingsConfigPath,
              detail: "keybindings source changed; reload before saving",
            }),
          );
        }
        const rules = yield* validateEditableRules(input.rules, keybindingsConfigPath);
        if (
          increasesOmittedInheritedDefaults(
            DEFAULT_RESOLVED_KEYBINDINGS,
            compileResolvedKeybindingsConfig(source.rules),
            compileResolvedKeybindingsConfig(rules),
          )
        ) {
          return yield* new KeybindingsConfigError({
            configPath: keybindingsConfigPath,
            detail: "This edit would displace a default shortcut. Remove another rule first.",
          });
        }
        const encoded = yield* encodeEditableRules(rules).pipe(
          Effect.mapError(
            (cause) =>
              new KeybindingsConfigError({
                configPath: keybindingsConfigPath,
                detail: "invalid keybindings rules",
                cause,
              }),
          ),
        );
        yield* fs.makeDirectory(path.dirname(keybindingsConfigPath), { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new KeybindingsConfigError({
                configPath: keybindingsConfigPath,
                detail: "failed to prepare keybindings config directory",
                cause,
              }),
          ),
        );
        yield* writeSafeConfigEffect({
          configPath: keybindingsConfigPath,
          expectedRevision: source.revision,
          content: encoded,
        });
        yield* invalidateResolvedConfigCache;
        const configState = yield* loadConfigStateFromDisk;
        yield* Cache.set(resolvedConfigCache, resolvedConfigCacheKey, configState);
        yield* emitChange(configState);
        return {
          revision: keybindingsSourceRevision(encoded),
          rules,
          defaults: DEFAULT_KEYBINDINGS,
        };
      }),
    );

  const revalidateAndEmit = serializeWrite(
    Effect.gen(function* () {
      yield* invalidateResolvedConfigCache;
      const configState = yield* loadConfigStateFromCacheOrDisk;
      yield* emitChange(configState);
    }),
  );

  const syncDefaultKeybindingsOnStartup = makeSyncDefaultKeybindingsOnStartup({
    serializeWrite,
    keybindingsConfigPath,
    defaultKeybindings: DEFAULT_KEYBINDINGS,
    loadRuntimeCustomKeybindingsConfig,
    writeConfigAtomically,
    invalidateResolvedConfigCache,
  });

  const startWatcher = makeStartWatcher({
    keybindingsConfigPath,
    fileSystem: fs,
    path,
    watcherScope,
    revalidateAndEmit,
  });

  const start = Effect.gen(function* () {
    const alreadyStarted = yield* Ref.get(startedRef);
    if (alreadyStarted) {
      return yield* Deferred.await(startedDeferred);
    }

    yield* Ref.set(startedRef, true);
    const startup = Effect.gen(function* () {
      yield* startWatcher;
      yield* syncDefaultKeybindingsOnStartup;
      yield* invalidateResolvedConfigCache;
      yield* loadConfigStateFromCacheOrDisk;
    });

    const startupExit = yield* Effect.exit(startup);
    if (startupExit._tag === "Failure") {
      yield* Deferred.failCause(startedDeferred, startupExit.cause).pipe(Effect.orDie);
      return yield* Effect.failCause(startupExit.cause);
    }

    yield* Deferred.succeed(startedDeferred, undefined).pipe(Effect.orDie);
  });

  const upsertKeybindingRule = makeUpsertKeybindingRule({
    configPath: keybindingsConfigPath,
    loadSource: loadEditableSource,
    defaultResolved: DEFAULT_RESOLVED_KEYBINDINGS,
    setSnapshot: (keybindings) =>
      Effect.gen(function* () {
        yield* Ref.set(lastGoodKeybindingsRef, keybindings);
        yield* Cache.set(resolvedConfigCache, resolvedConfigCacheKey, { keybindings, issues: [] });
      }),
    emit: (keybindings) => emitChange({ keybindings, issues: [] }),
  });

  return {
    start,
    ready: Deferred.await(startedDeferred),
    syncDefaultKeybindingsOnStartup,
    loadConfigState: loadConfigStateFromCacheOrDisk,
    getSnapshot: loadConfigStateFromCacheOrDisk,
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub).pipe(Stream.rechunk(1));
    },
    openChanges: PubSub.subscribe(changesPubSub).pipe(
      Effect.map((subscription) => Stream.fromSubscription(subscription).pipe(Stream.rechunk(1))),
    ),
    getEditableSnapshot,
    editRules,
    upsertKeybindingRule: (rule) => upsertSemaphore.withPermits(1)(upsertKeybindingRule(rule)),
  } satisfies KeybindingsShape;
});

export const KeybindingsLive = Layer.effect(Keybindings, makeKeybindings);
