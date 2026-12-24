import path from "node:path";

import {
  DEFAULT_TERMINAL_ID,
  type TerminalEvent,
  type TerminalOpenInput,
  type TerminalRestartInput,
} from "@bigbud/contracts";
import { Duration, Effect, FileSystem, Option, PlatformError, Ref, Schedule, Scope } from "effect";

import type { TerminalManagerShape } from "../Services/Manager";
import {
  type PtyAdapterShape,
  type PtyExitEvent,
  type PtyProcess,
  type PtySpawnInput,
  PtySpawnError,
} from "../Services/PTY";
import { makeTerminalManagerWithOptions } from "./Manager";
import type { RemoteTerminalProcessInspector } from "./Manager.remote-inspection.ts";
import type { TerminalSubprocessChecker } from "./Manager.shell.ts";
import type { TerminalAgentDetector } from "./Manager.agentDetection";
import type { TerminalManagerOptions } from "./Manager.types";
import * as Base64Url from "effect/encoding/Base64Url";

export class FakePtyProcess implements PtyProcess {
  readonly writes: string[] = [];
  readonly resizeCalls: Array<{ cols: number; rows: number }> = [];
  readonly killSignals: Array<string | undefined> = [];
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<(event: PtyExitEvent) => void>();
  killed = false;
  paused = false;
  /** Simulates native calls on a descriptor that closed when the process exited. */
  throwOnWrite = false;
  throwOnResize = false;
  exitOnSignal: string | null = "SIGTERM";

  constructor(readonly pid: number) {}

  pause = (): void => {
    this.paused = true;
  };

  resume = (): void => {
    this.paused = false;
  };

  write(data: string): void {
    if (this.throwOnWrite) throw new Error("EBADF: bad file descriptor, write");
    this.writes.push(data);
  }

  resize(cols: number, rows: number): void {
    if (this.throwOnResize) throw new Error("ioctl(2) failed, EBADF");
    this.resizeCalls.push({ cols, rows });
  }

  kill(signal?: string): void {
    this.killed = true;
    this.killSignals.push(signal);
    if (signal === this.exitOnSignal) this.emitExit({ exitCode: 0, signal: null });
  }

  onData(callback: (data: string) => void): () => void {
    this.dataListeners.add(callback);
    return () => {
      this.dataListeners.delete(callback);
    };
  }

  onExit(callback: (event: PtyExitEvent) => void): () => void {
    this.exitListeners.add(callback);
    return () => {
      this.exitListeners.delete(callback);
    };
  }

  emitData(data: string): void {
    for (const listener of this.dataListeners) {
      listener(data);
    }
  }

  emitExit(event: PtyExitEvent): void {
    for (const listener of this.exitListeners) {
      listener(event);
    }
  }
}

export class FakePtyAdapter implements PtyAdapterShape {
  readonly spawnInputs: PtySpawnInput[] = [];
  readonly processes: FakePtyProcess[] = [];
  readonly spawnFailures: Error[] = [];
  /** Thrown as defects, like a native spawn that throws synchronously. */
  readonly spawnDefects: unknown[] = [];
  /** Thrown from `spawn` itself, before any Effect is returned. */
  readonly spawnThrows: unknown[] = [];
  /** When set, spawns wait for it, keeping their sessions in `starting`. */
  spawnGate: Promise<void> | null = null;
  private nextPid = 9000;

  constructor(private readonly mode: "sync" | "async" = "sync") {}

  spawn(input: PtySpawnInput): Effect.Effect<PtyProcess, PtySpawnError> {
    this.spawnInputs.push(input);
    if (this.spawnThrows.length > 0) throw this.spawnThrows.shift();
    if (this.spawnDefects.length > 0) return Effect.die(this.spawnDefects.shift());
    const gate = this.spawnGate;
    if (gate) {
      return Effect.promise(() => gate).pipe(Effect.andThen(Effect.suspend(() => this.spawnNow())));
    }
    return this.spawnNow();
  }

  private spawnNow(): Effect.Effect<PtyProcess, PtySpawnError> {
    const failure = this.spawnFailures.shift();
    if (failure) {
      return Effect.fail(
        new PtySpawnError({
          adapter: "fake",
          message: "Failed to spawn PTY process",
          cause: failure,
        }),
      );
    }
    const process = new FakePtyProcess(this.nextPid++);
    this.processes.push(process);
    if (this.mode === "async") {
      return Effect.tryPromise({
        try: async () => process,
        catch: (cause) =>
          new PtySpawnError({
            adapter: "fake",
            message: "Failed to spawn PTY process",
            cause,
          }),
      });
    }
    return Effect.succeed(process);
  }
}

export const waitFor = <E, R>(
  predicate: Effect.Effect<boolean, E, R>,
  timeout: Duration.Input = 800,
): Effect.Effect<void, Error | E, R> =>
  predicate.pipe(
    Effect.filterOrFail(
      (done) => done,
      () => new Error("Condition not met"),
    ),
    Effect.retry(Schedule.spaced("15 millis")),
    Effect.timeoutOption(timeout),
    Effect.flatMap((result) =>
      Option.match(result, {
        onNone: () => Effect.fail(new Error("Timed out waiting for condition")),
        onSome: () => Effect.void,
      }),
    ),
  );

export function openInput(overrides: Partial<TerminalOpenInput> = {}): TerminalOpenInput {
  return {
    threadId: "thread-1",
    terminalId: DEFAULT_TERMINAL_ID,
    cwd: process.cwd(),
    cols: 100,
    rows: 24,
    ...overrides,
  };
}

export function restartInput(overrides: Partial<TerminalRestartInput> = {}): TerminalRestartInput {
  return {
    threadId: "thread-1",
    terminalId: DEFAULT_TERMINAL_ID,
    cwd: process.cwd(),
    cols: 100,
    rows: 24,
    ...overrides,
  };
}

export function historyLogName(threadId: string): string {
  return `terminal_${Base64Url.encode(threadId)}.log`;
}

export function multiTerminalHistoryLogName(threadId: string, terminalId: string): string {
  const threadPart = `terminal_${Base64Url.encode(threadId)}`;
  if (terminalId === DEFAULT_TERMINAL_ID) {
    return `${threadPart}.log`;
  }
  return `${threadPart}_${Base64Url.encode(terminalId)}.log`;
}

export function historyLogPath(logsDir: string, threadId = "thread-1"): string {
  return path.join(logsDir, historyLogName(threadId));
}

export function multiTerminalHistoryLogPath(
  logsDir: string,
  threadId = "thread-1",
  terminalId = "default",
): string {
  return path.join(logsDir, multiTerminalHistoryLogName(threadId, terminalId));
}

export function makeDirectory(filePath: string) {
  return Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
    fs.makeDirectory(filePath, { recursive: true }),
  );
}

export function chmod(filePath: string, mode: number) {
  return Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) => fs.chmod(filePath, mode));
}

export function pathExists(filePath: string) {
  return Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) => fs.exists(filePath));
}

export function readFileString(filePath: string) {
  return Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) => fs.readFileString(filePath));
}

export function writeFileString(filePath: string, contents: string) {
  return Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
    fs.writeFileString(filePath, contents),
  );
}

export interface CreateManagerOptions {
  getLocalShellDefault?: TerminalManagerOptions["getLocalShellDefault"];
  resolveShellProfile?: TerminalManagerOptions["resolveShellProfile"];
  shellResolver?: () => string;
  subprocessChecker?: TerminalSubprocessChecker;
  agentDetector?: TerminalAgentDetector;
  remoteProcessInspector?: RemoteTerminalProcessInspector;
  subprocessPollIntervalMs?: number;
  processKillGraceMs?: number;
  maxRetainedInactiveSessions?: number;
  ptyAdapter?: FakePtyAdapter;
  releaseWorktreeLease?: (input: { threadId: string; terminalId: string }) => Effect.Effect<void>;
  workSink?: TerminalManagerOptions["workSink"];
  commandHistorySink?: TerminalManagerOptions["commandHistorySink"];
  terminalHookLifecycle?: TerminalManagerOptions["terminalHookLifecycle"];
  shellIntegrationEnv?: TerminalManagerOptions["shellIntegrationEnv"];
}

export interface ManagerFixture {
  readonly baseDir: string;
  readonly logsDir: string;
  readonly ptyAdapter: FakePtyAdapter;
  readonly manager: TerminalManagerShape;
  readonly getEvents: Effect.Effect<ReadonlyArray<TerminalEvent>>;
}

export const createManager = (
  historyLineLimit = 5,
  options: CreateManagerOptions = {},
): Effect.Effect<
  ManagerFixture,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Scope.Scope
> =>
  Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
    Effect.gen(function* () {
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "bigbud-terminal-" });
      const logsDir = path.join(baseDir, "userdata", "logs", "terminals");
      const ptyAdapter = options.ptyAdapter ?? new FakePtyAdapter();

      const manager = yield* makeTerminalManagerWithOptions({
        logsDir,
        getLocalShellDefault: options.getLocalShellDefault,
        historyLineLimit,
        ptyAdapter,
        // SSH folder resolution is the owner's cwd probe; this fake resolves the exact path.
        directSshCwdOwner: { probeCwd: async ({ cwd }) => ({ kind: "resolved", cwd }) },
        ...(options.resolveShellProfile
          ? { resolveShellProfile: options.resolveShellProfile }
          : {}),
        ...(options.releaseWorktreeLease
          ? { releaseWorktreeLease: options.releaseWorktreeLease }
          : {}),
        ...(options.shellResolver !== undefined ? { shellResolver: options.shellResolver } : {}),
        ...(options.subprocessChecker !== undefined
          ? { subprocessChecker: options.subprocessChecker }
          : {}),
        agentDetector: options.agentDetector ?? (() => Effect.succeed(new Map())),
        ...(options.remoteProcessInspector
          ? { remoteProcessInspector: options.remoteProcessInspector }
          : {}),
        ...(options.subprocessPollIntervalMs !== undefined
          ? { subprocessPollIntervalMs: options.subprocessPollIntervalMs }
          : {}),
        ...(options.processKillGraceMs !== undefined
          ? { processKillGraceMs: options.processKillGraceMs }
          : {}),
        ...(options.workSink ? { workSink: options.workSink } : {}),
        ...(options.commandHistorySink ? { commandHistorySink: options.commandHistorySink } : {}),
        ...(options.terminalHookLifecycle
          ? { terminalHookLifecycle: options.terminalHookLifecycle }
          : {}),
        ...(options.shellIntegrationEnv
          ? { shellIntegrationEnv: options.shellIntegrationEnv }
          : {}),
        ...(options.maxRetainedInactiveSessions !== undefined
          ? { maxRetainedInactiveSessions: options.maxRetainedInactiveSessions }
          : {}),
      });
      const eventsRef = yield* Ref.make<ReadonlyArray<TerminalEvent>>([]);
      const scope = yield* Effect.scope;
      const unsubscribe = yield* manager.subscribe((event) =>
        Ref.update(eventsRef, (events) => [...events, event]),
      );
      yield* Scope.addFinalizer(scope, Effect.sync(unsubscribe));

      return {
        baseDir,
        logsDir,
        ptyAdapter,
        manager,
        getEvents: Ref.get(eventsRef),
      };
    }),
  );
