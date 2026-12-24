import { mkdir, realpath, lstat } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Layer, Option } from "effect";

import { LocalWorkspaceWatchAgent } from "../../remote-agent/localWorkspaceWatchAgent.ts";
import { isThisComputerSearchAllowedByPolicy } from "../../search/SystemSearch.policy.ts";
import { ServerConfig } from "../../startup/config.ts";
import {
  LocalWorkspaceAgent,
  type LocalWorkspaceAgentShape,
} from "../Services/LocalWorkspaceAgent.ts";

// Only the configured backend state tree is eligible. Never chmod, follow a
// redirected leaf, or substitute the project directory when storage is absent.
// Windows has no mode bits: the agent itself refuses the folder unless only the user,
// SYSTEM and Administrators own or can change it, and creates every journal entry with
// an owner-only DACL.
export async function localPublicationDirectory(stateDir: string, platform = process.platform) {
  const directory = join(await realpath(stateDir), "scoped-publications");
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const entry = await lstat(directory);
  const unsafe =
    platform === "win32"
      ? !entry.isDirectory() || entry.isSymbolicLink()
      : !entry.isDirectory() ||
        entry.uid !== process.geteuid?.() ||
        (entry.mode & 0o7777) !== 0o700;
  if (unsafe) throw new Error("Unsafe scoped publication directory");
  return directory;
}

type ClosableAgent = LocalWorkspaceAgentShape & { readonly close: () => void };

/**
 * Owns the shared local agent for the layer's lifetime and closes it on release. Only the
 * desktop-embedded backend starts it with `--os-index` ("this computer" search) on every desktop
 * platform (Spotlight, Windows Search, `locate`), and never when the managed-device policy turns
 * that search off.
 */
export function makeLocalWorkspaceAgentLayer(
  makeAgent: (options: {
    readonly osIndex: boolean;
    readonly publicationDirectory?: string | undefined;
  }) => ClosableAgent = (options) => new LocalWorkspaceWatchAgent(options),
) {
  return Layer.effect(
    LocalWorkspaceAgent,
    Effect.gen(function* () {
      const config = yield* Effect.serviceOption(ServerConfig);
      const osIndex =
        Option.isSome(config) &&
        config.value.mode === "desktop" &&
        isThisComputerSearchAllowedByPolicy();
      const publicationDirectory =
        Option.isSome(config) &&
        config.value.mode === "desktop" &&
        config.value.stateDir &&
        ["darwin", "linux", "win32"].includes(process.platform)
          ? yield* Effect.tryPromise(() => localPublicationDirectory(config.value.stateDir)).pipe(
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      const agent = yield* Effect.acquireRelease(
        Effect.sync(() => makeAgent({ osIndex, publicationDirectory })),
        (owned) => Effect.sync(() => owned.close()),
      );
      return {
        get agentEpoch() {
          return agent.agentEpoch;
        },
        getConnection: () => agent.getConnection(),
        getWorkspaceClient: () => agent.getWorkspaceClient(),
      } satisfies LocalWorkspaceAgentShape;
    }),
  );
}

export const LocalWorkspaceAgentLive = makeLocalWorkspaceAgentLayer();
