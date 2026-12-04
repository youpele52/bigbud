import { Effect, FileSystem, Path } from "effect";
import { ChildProcess } from "effect/unstable/process";

import { BuildScriptError, commandOutputOptions, runCommand, type BuildArch } from "./shared.ts";

export const stageMacFilePromiseNative = Effect.fn("stageMacFilePromiseNative")(function* (input: {
  readonly repoRoot: string;
  readonly stageDesktopDir: string;
  readonly arch: typeof BuildArch.Type;
  readonly verbose: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const output = path.join(input.stageDesktopDir, "native/macosFilePromise.node");
  const script = path.join(input.repoRoot, "apps/desktop/native/buildMacFilePromise.mjs");
  yield* fs.makeDirectory(path.dirname(output), { recursive: true });

  const architectures = input.arch === "universal" ? ["arm64", "x64"] : [input.arch];
  const builtPaths: string[] = [];
  for (const architecture of architectures) {
    const builtPath = architectures.length === 1 ? output : `${output}.${architecture}`;
    yield* runCommand(
      ChildProcess.make(process.execPath, [script, builtPath, architecture], {
        cwd: input.repoRoot,
        ...commandOutputOptions(input.verbose),
      }),
    );
    builtPaths.push(builtPath);
  }
  if (builtPaths.length === 2) {
    yield* runCommand(
      ChildProcess.make("xcrun", ["lipo", "-create", ...builtPaths, "-output", output], {
        cwd: input.repoRoot,
        ...commandOutputOptions(input.verbose),
      }),
    );
    for (const builtPath of builtPaths) yield* fs.remove(builtPath);
  }
  if (!(yield* fs.exists(output))) {
    return yield* new BuildScriptError({
      message: `Could not stage macOS file-promise native addon at ${output}.`,
    });
  }
});
