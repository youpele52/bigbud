import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { currentPrivateRuntime, type AdmissionFactory } from "./WorkspacePrivateRuntime.ts";
import { recoveredWorkerRuntime } from "./WorkspaceWorker.runtime.ts";

// A named recipient owns the Codex configuration. Never use the caller's
// model, endpoint, or cwd to manufacture a fallback worker.
export const privateWorkerSettings = Effect.serviceOption(ServerSettingsService).pipe(
  Effect.map(Option.getOrUndefined),
);
export const privateWorker = Effect.fn("WorkspaceWorker.private")(function* (
  issue: AdmissionFactory,
  threadId: string,
  epoch: number,
  recipientId: string | undefined,
  settings: Effect.Success<typeof privateWorkerSettings>,
) {
  const runtime = yield* currentPrivateRuntime;
  if (
    !runtime ||
    runtime.issue !== issue ||
    runtime.threadId !== threadId ||
    !recipientId ||
    !settings
  )
    return null;
  const parent = runtime.claimRecipient(epoch, recipientId);
  if (!parent) return null;
  const config = Effect.gen(function* () {
    const { providers } = yield* settings.getSettings;
    if (!parent.current() || !providers[runtime.provider].enabled || !providers.codex.enabled)
      return null;
    return providers.codex.binaryPath;
  }).pipe(Effect.orElseSucceed(() => null));
  const binary = yield* config;
  if (!binary) return null;
  return {
    provider: runtime.provider,
    current: Effect.map(config, (value) => value === binary),
    run: recoveredWorkerRuntime(binary, parent.targetEndpoint),
  };
});
