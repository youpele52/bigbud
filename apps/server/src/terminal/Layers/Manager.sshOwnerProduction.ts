import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { makeRemoteAgentRuntimeBindings } from "../../persistence/Layers/RemoteAgentRuntimeBindings.ts";
import { ProjectionProjectRepository } from "../../persistence/Services/ProjectionProjects.ts";
import { makeLazySshOwnerProductionTerminal } from "../../ssh/sshOwnerProductionTerminal.lazy.ts";
import {
  readSshOwnerProductionOwner,
  readSshOwnerTerminalOwner,
} from "../../ssh/sshOwnerProductionRegistry.ts";
import { makeProductionShellProfiles } from "./ShellProfiles.sshOwner.ts";
import { ServerSettingsService } from "../../ws/serverSettings.ts";
import { DirectSshHookPolicy } from "../../ssh/sshOwnerProductionTerminalHooks.policy.ts";

/**
 * W2 T-term: the production direct-SSH terminal composition for the terminal
 * manager. Every direct SSH pane runs through the live Rust owner.
 */
export const makeProductionSshTerminal = Effect.fn("makeProductionSshTerminal")(function* (
  sql: SqlClient.SqlClient,
) {
  const owners = yield* makeRemoteAgentRuntimeBindings.pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.orDie,
  );
  const projects = yield* Effect.serviceOption(ProjectionProjectRepository);
  const services = yield* Effect.context<never>();
  // The live target set for quit: every non-deleted project's execution target.
  const targets = async (): Promise<ReadonlyArray<string>> => {
    if (Option.isNone(projects)) return [];
    const rows = await Effect.runPromiseWith(services)(projects.value.listAll());
    return [
      ...new Set(
        rows.filter((row) => row.deletedAt === null).map((row) => String(row.executionTargetId)),
      ),
    ];
  };
  const shellProfiles = makeProductionShellProfiles(readSshOwnerProductionOwner);
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const hookPolicy = new DirectSshHookPolicy();
  hookPolicy.apply(settings?.currentSnapshot?.()?.settings);
  const unsubscribe = settings?.onSnapshotChange?.(({ settings: next }) => hookPolicy.apply(next));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribe?.();
      hookPolicy.apply();
    }),
  );
  const terminal = makeLazySshOwnerProductionTerminal({
    hookPolicy,
    helperEnabled: (target) =>
      settings?.currentSnapshot?.()?.settings.terminalHelperTargets?.includes(target) === true,
    read: readSshOwnerTerminalOwner,
    hookRead: readSshOwnerProductionOwner,
    owners: () => owners,
    targets,
    shellFor: shellProfiles.shellFor,
  });
  return { ...terminal, shellProfiles };
});
