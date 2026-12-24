import { Effect } from "effect";
import { stageVoice } from "./voice.ts";
import { stagePackagedCommandLineLauncher } from "./commandLineLauncher.ts";

import { stagePackagedDesktopSupervisor } from "./desktopSupervisor.ts";
import { stagePackagedProviderSandbox } from "./sandboxLauncher.ts";
import { type BuildArch, type BuildPlatform } from "./shared.ts";
import { stagePackagedSshOwner } from "./sshOwner.ts";
import { stagePackagedWorkspaceAgent } from "./workspaceAgent.ts";
import { stagePackagedMaintenanceBinaries } from "./maintenanceBinaries.ts";
import { stageMacFilePromiseNative } from "./macFilePromise.ts";

export const stageDesktopNativeSidecars = Effect.fn("stageDesktopNativeSidecars")(
  function* (input: {
    readonly repoRoot: string;
    readonly stageDesktopDir: string;
    readonly stageServerDir: string;
    readonly platform: typeof BuildPlatform.Type;
    readonly arch: typeof BuildArch.Type;
    readonly skipBuild: boolean;
    readonly verbose: boolean;
  }) {
    yield* stagePackagedWorkspaceAgent(input);
    yield* stagePackagedDesktopSupervisor(input);
    yield* stagePackagedProviderSandbox(input);
    yield* stagePackagedMaintenanceBinaries(input);
    yield* stageVoice(input);
    yield* stagePackagedCommandLineLauncher(input);
    yield* stagePackagedSshOwner(input);
    if (input.platform === "mac") {
      yield* stageMacFilePromiseNative({
        repoRoot: input.repoRoot,
        stageDesktopDir: input.stageDesktopDir,
        arch: input.arch,
        verbose: input.verbose,
      });
    }
  },
);
