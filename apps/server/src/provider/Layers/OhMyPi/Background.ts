import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { TextGenerationError, type ModelSelection } from "@bigbud/contracts";
import {
  matchesMetadataEndpoint,
  metadataVersion,
  ohMyPiMetadataIdentity,
} from "./MetadataIdentity.ts";
import { record } from "./Adapter.session.ts";
import { getOhMyPiVersion } from "./Cli.ts";
import { requireSupportedOhMyPiVersion } from "./Provider.version.ts";
import { spawnOhMyPi, type OhMyPiProcess } from "./RpcProcess.ts";
import type { ServerSettingsService } from "../../../ws/serverSettings.ts";
import type { BoundMetadataAttempt } from "../../../git/Layers/MetadataTextGeneration.ts";
// No persistent session, project discovery, tools, output-schema yield tool or automatic follow-ups.
const args = [
  "--mode",
  "rpc",
  "--no-ui",
  "--no-session",
  "--no-tools",
  "--no-extensions",
  "--no-context-files",
  "--no-skills",
  "--no-rules",
  "--no-title",
  "--no-judge",
  "--no-prewalk",
];

export type OhMyPiBackgroundSettings = Pick<typeof ServerSettingsService.Service, "getSettings">;

export function runIsolatedOhMyPi(
  settings: OhMyPiBackgroundSettings,
  operation: string,
  selection: ModelSelection,
  prompt: string,
  metadataAttempt?: BoundMetadataAttempt,
) {
  return Effect.gen(function* () {
    let pending = false;
    const failure = () =>
      new TextGenerationError({
        operation,
        kind: pending ? "uncertain" : "provider",
        detail: "oh-my-pi could not complete isolated text generation with the selected model.",
      });
    const config = metadataAttempt
      ? metadataAttempt.providerSettings.ohMyPi
      : (yield* settings.getSettings.pipe(Effect.mapError(failure))).providers.ohMyPi;
    if (selection.provider !== "ohMyPi") return yield* failure();
    const { model, subProviderID: provider } = selection;
    if (
      !config.enabled ||
      !provider?.trim() ||
      !model.trim() ||
      provider.startsWith("-") ||
      model.startsWith("-") ||
      model === "default"
    )
      return yield* failure();
    const level = selection.options?.thinkingLevel;
    const id = randomUUID();
    let rpc: OhMyPiProcess | undefined;
    let finish!: (ok: boolean) => void;
    const result = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    let failed = false;
    function stop() {
      failed = true;
      finish(false);
      return rpc?.close();
    }
    const text = yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => mkdtemp(join(tmpdir(), "bigbud-omp-text-")),
        catch: failure,
      }),
      (cwd) =>
        Effect.gen(function* () {
          const process = yield* Effect.tryPromise({
            try: async (signal) => {
              const env: NodeJS.ProcessEnv = metadataAttempt ? { ...globalThis.process.env } : {};
              const identity = metadataAttempt
                ? await ohMyPiMetadataIdentity(selection, config, env)
                : null;
              if (
                metadataAttempt &&
                (metadataAttempt.executionTarget !== "local" ||
                  !identity ||
                  identity.accountIdentity !== metadataAttempt.accountIdentity ||
                  identity.transport !== metadataAttempt.transport)
              )
                throw failure();
              const binaryPath = identity?.binaryPath ?? config.binaryPath;
              const version = await getOhMyPiVersion(binaryPath);
              requireSupportedOhMyPiVersion(version);
              if (identity && version !== metadataVersion) throw failure();
              signal.throwIfAborted();
              rpc = await spawnOhMyPi({
                binaryPath,
                ...(identity
                  ? {
                      env: {
                        HOME: cwd,
                        TMPDIR: cwd,
                        XDG_CONFIG_HOME: cwd,
                        XDG_DATA_HOME: cwd,
                        XDG_CACHE_HOME: cwd,
                        OPENAI_API_KEY: env.OPENAI_API_KEY,
                      },
                    }
                  : {}),
                cwd,
                args: [
                  ...args,
                  "--provider",
                  provider,
                  "--model",
                  model,
                  ...(level ? ["--thinking", level] : []),
                ],
                signal,
                onExit: stop,
                onFrame(frame) {
                  if (frame.type === "prompt_result" && frame.id === id)
                    finish(frame.status === "completed");
                  if (
                    [
                      "tool_execution_start",
                      "extension_ui_request",
                      "auto_retry_start",
                      "auto_compaction_start",
                      "subagent_event",
                    ].includes(frame.type)
                  )
                    stop();
                },
              });
              if (failed || signal.aborted) {
                await rpc.close();
                throw failure();
              }
              const { request } = rpc;
              await request({ type: "set_auto_retry", enabled: false });
              await request({ type: "set_auto_compaction", enabled: false });
              const verify = async () => {
                const state = record(await request({ type: "get_state" }));
                const current = record(state.model);
                if (
                  failed ||
                  state.sessionFile ||
                  state.planModeEnabled ||
                  state.isSettled !== true ||
                  (metadataAttempt && !matchesMetadataEndpoint(current)) ||
                  current.id !== model ||
                  current.provider !== provider ||
                  (level && (state.configuredThinkingLevel ?? state.thinkingLevel) !== level)
                )
                  throw failure();
              };
              await verify();
              return { request, verify };
            },
            catch: failure,
          });
          if (metadataAttempt) yield* metadataAttempt.beforeDispatch();
          return yield* Effect.tryPromise({
            try: async () => {
              pending = true;
              const admission = await process.request({ type: "prompt", id, message: prompt });
              if ((admission && record(admission).agentInvoked === false) || !(await result))
                throw failure();
              await process.verify();
              pending = false;
              return record(await process.request({ type: "get_last_assistant_text" })).text;
            },
            catch: failure,
          });
        }).pipe(
          Effect.timeoutOrElse({ duration: "60 seconds", orElse: () => Effect.fail(failure()) }),
        ),
      (cwd) =>
        Effect.promise(async () => {
          await stop();
          await rm(cwd, { recursive: true, force: true });
        }).pipe(Effect.ignoreCause),
    );
    if (typeof text !== "string" || !text.trim()) return yield* failure();
    return text;
  });
}

/** Treat the review input as text, never an RPC slash command or shell escape. */
export function makeOhMyPiBackgroundReview(settings: OhMyPiBackgroundSettings) {
  return Effect.fn("OhMyPi.backgroundReview")(function* ({
    modelSelection,
    input,
  }: {
    readonly modelSelection: ModelSelection;
    readonly input: string;
  }) {
    const operation = "backgroundReview";
    if (!input.trim())
      return yield* new TextGenerationError({
        operation,
        kind: "invalid-input",
        detail: "Empty background review input.",
      });
    const text = yield* runIsolatedOhMyPi(
      settings,
      operation,
      modelSelection,
      `Review the following input and return only the requested response.\n\n${input}`,
    );
    if (text.length > 24_000)
      return yield* new TextGenerationError({
        operation,
        kind: "provider",
        detail: "Background review response exceeded 24000 characters.",
      });
    return text;
  });
}
