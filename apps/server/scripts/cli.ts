#!/usr/bin/env node

import {
  stageHostOrganizationSupervisor,
  stageReleasedOrganizationSupervisors,
  assertCompleteOrganizationSupervisorSet,
} from "./organizationSupervisor.ts";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Data, Effect, FileSystem, Logger, Option, Path } from "effect";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  DEVELOPMENT_ICON_OVERRIDES,
  PUBLISH_ICON_OVERRIDES,
} from "../../../scripts/lib/brand-assets.ts";
import rootPackageJson from "../../../package.json" with { type: "json" };
import serverPackageJson from "../package.json" with { type: "json" };
import { resolveServerPublishDependencies } from "./cli.publishManifest.ts";
import {
  assertCompleteServerSshOwnerSet,
  stageHostServerSshOwner,
  stageReleasedServerSshOwners,
} from "./sshOwner.ts";
import {
  assertCompleteServerWorkspaceAgentSet,
  stageHostServerWorkspaceAgent,
  stageReleasedServerWorkspaceAgents,
} from "./workspaceAgent.ts";
import { stageHostServerMaintenanceWorkers } from "./maintenanceWorkers.ts";
import { makeShellSafeCommand } from "@bigbud/shared/windowsShellCommand";

// Keep the Node-run build CLI independent from the contracts source barrel.
const APP_SERVER_NAME = "bigbud server";

class CliError extends Data.TaggedError("CliError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("../../..", import.meta.url))),
);

const runCommand = Effect.fn("runCommand")(function* (command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(command);
  const exitCode = yield* child.exitCode;

  if (exitCode !== 0) {
    return yield* new CliError({
      message: `Command exited with non-zero exit code (${exitCode})`,
    });
  }
});

interface PublishIconBackup {
  readonly targetPath: string;
  readonly backupPath: string;
}

const applyPublishIconOverrides = Effect.fn("applyPublishIconOverrides")(function* (
  repoRoot: string,
  serverDir: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const backups: PublishIconBackup[] = [];

  for (const override of PUBLISH_ICON_OVERRIDES) {
    const sourcePath = path.join(repoRoot, override.sourceRelativePath);
    const targetPath = path.join(serverDir, override.targetRelativePath);
    const backupPath = `${targetPath}.publish-bak`;

    if (!(yield* fs.exists(sourcePath))) {
      return yield* new CliError({
        message: `Missing publish icon source: ${sourcePath}`,
      });
    }
    if (!(yield* fs.exists(targetPath))) {
      return yield* new CliError({
        message: `Missing publish icon target: ${targetPath}. Run the build subcommand first.`,
      });
    }

    yield* fs.copyFile(targetPath, backupPath);
    yield* fs.copyFile(sourcePath, targetPath);
    backups.push({ targetPath, backupPath });
  }

  yield* Effect.log("[cli] Applied publish icon overrides to dist/client");
  return backups as ReadonlyArray<PublishIconBackup>;
});

const restorePublishIconOverrides = Effect.fn("restorePublishIconOverrides")(function* (
  backups: ReadonlyArray<PublishIconBackup>,
) {
  const fs = yield* FileSystem.FileSystem;
  for (const backup of backups) {
    if (!(yield* fs.exists(backup.backupPath))) {
      continue;
    }
    yield* fs.rename(backup.backupPath, backup.targetPath);
  }
});

const applyDevelopmentIconOverrides = Effect.fn("applyDevelopmentIconOverrides")(function* (
  repoRoot: string,
  serverDir: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;

  for (const override of DEVELOPMENT_ICON_OVERRIDES) {
    const sourcePath = path.join(repoRoot, override.sourceRelativePath);
    const targetPath = path.join(serverDir, override.targetRelativePath);

    if (!(yield* fs.exists(sourcePath))) {
      return yield* new CliError({
        message: `Missing development icon source: ${sourcePath}`,
      });
    }
    if (!(yield* fs.exists(targetPath))) {
      return yield* new CliError({
        message: `Missing development icon target: ${targetPath}. Build web first.`,
      });
    }

    yield* fs.copyFile(sourcePath, targetPath);
  }

  yield* Effect.log("[cli] Applied development icon overrides to dist/client");
});

// ---------------------------------------------------------------------------
// build subcommand
// ---------------------------------------------------------------------------

const buildCmd = Command.make(
  "build",
  {
    verbose: Flag.Boolean("verbose").pipe(Flag.withDefault(false)),
  },
  (config) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const repoRoot = yield* RepoRoot;
      const serverDir = path.join(repoRoot, "apps/server");

      yield* Effect.log("[cli] Running tsdown...");
      yield* runCommand(
        ChildProcess.make({
          cwd: serverDir,
          stdout: config.verbose ? "inherit" : "ignore",
          stderr: "inherit",
          // Windows needs shell mode to resolve .cmd shims (e.g. bun.cmd). A shell template
          // without interpolation is passed to the shell as written.
          shell: process.platform === "win32",
        })`bun tsdown`,
      );

      const webDist = path.join(repoRoot, "apps/web/dist");
      const clientTarget = path.join(serverDir, "dist/client");
      const mobileWebDist = path.join(repoRoot, "apps/mobile-web/dist");
      const mobileWebTarget = path.join(serverDir, "dist/mobile-web");

      if (yield* fs.exists(webDist)) {
        yield* fs.copy(webDist, clientTarget);
        yield* applyDevelopmentIconOverrides(repoRoot, serverDir);
        yield* Effect.log("[cli] Bundled web app into dist/client");
      } else {
        yield* Effect.logWarning("[cli] Web dist not found — skipping client bundle.");
      }

      if (yield* fs.exists(mobileWebDist)) {
        const indexHtml = yield* fs.readFileString(path.join(mobileWebDist, "index.html"));
        if (indexHtml.includes('src="/mobile/assets/')) {
          yield* fs.copy(mobileWebDist, mobileWebTarget);
          yield* Effect.log("[cli] Bundled mobile companion into dist/mobile-web");
        } else {
          yield* Effect.logWarning(
            "[cli] Mobile web dist is not a desktop build — run 'bun run build:mobile-web:desktop' first.",
          );
        }
      } else {
        yield* Effect.logWarning(
          "[cli] Mobile web dist not found — skipping mobile companion bundle.",
        );
      }

      yield* Effect.try({
        try: () => stageHostServerWorkspaceAgent(repoRoot, serverDir),
        catch: (cause) =>
          new CliError({ message: "Failed to stage the server workspace watcher agent.", cause }),
      });
      yield* Effect.tryPromise({
        try: () => stageHostOrganizationSupervisor(repoRoot, serverDir),
        catch: (cause) =>
          new CliError({ message: "Failed to stage native thread organisation", cause }),
      });
      yield* Effect.try({
        try: () => stageHostServerSshOwner(repoRoot, serverDir),
        catch: (cause) => new CliError({ message: "Failed to stage the native SSH owner.", cause }),
      });
      yield* Effect.try({
        try: () => stageHostServerMaintenanceWorkers(repoRoot, serverDir),
        catch: (cause) =>
          new CliError({ message: "Failed to stage native maintenance workers.", cause }),
      });
      yield* Effect.log(
        "[cli] Bundled native workspace, organisation, SSH and maintenance helpers",
      );
    }),
).pipe(Command.withDescription("Build the server package (tsdown + bundle web client)."));

// ---------------------------------------------------------------------------
// publish subcommand
// ---------------------------------------------------------------------------

const publishCmd = Command.make(
  "publish",
  {
    tag: Flag.String("tag").pipe(Flag.withDefault("latest")),
    access: Flag.String("access").pipe(Flag.withDefault("public")),
    appVersion: Flag.String("app-version").pipe(Flag.optional),
    provenance: Flag.Boolean("provenance").pipe(Flag.withDefault(false)),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    verbose: Flag.Boolean("verbose").pipe(Flag.withDefault(false)),
  },
  (config) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const repoRoot = yield* RepoRoot;
      const serverDir = path.join(repoRoot, "apps/server");
      const packageJsonPath = path.join(serverDir, "package.json");
      const backupPath = `${packageJsonPath}.bak`;
      const dependencies = yield* Effect.try({
        try: () =>
          resolveServerPublishDependencies(
            serverPackageJson.dependencies,
            rootPackageJson.workspaces.catalog,
          ),
        catch: (cause) =>
          new CliError({
            message: `Unable to prepare server publish dependencies: ${String(cause)}`,
            cause,
          }),
      });

      // Assert build assets exist
      for (const relPath of ["dist/bin.mjs", "dist/client/index.html"]) {
        const abs = path.join(serverDir, relPath);
        if (!(yield* fs.exists(abs))) {
          return yield* new CliError({
            message: `Missing build asset: ${abs}. Run the build subcommand first.`,
          });
        }
      }
      yield* Effect.try({
        try: () => {
          stageReleasedServerWorkspaceAgents(repoRoot, serverDir);
          assertCompleteServerWorkspaceAgentSet(serverDir);
          stageReleasedOrganizationSupervisors(repoRoot, serverDir);
          assertCompleteOrganizationSupervisorSet(serverDir);
          stageReleasedServerSshOwners(repoRoot, serverDir);
          assertCompleteServerSshOwnerSet(serverDir);
        },
        catch: (cause) =>
          new CliError({
            message:
              "Server publish requires verified native helpers for every target, and SSH owners for macOS arm64/x64, Linux x64/arm64 and Windows x64.",
            cause,
          }),
      });

      yield* Effect.acquireUseRelease(
        // Acquire: back up package.json and write the staged publish manifest.
        Effect.gen(function* () {
          const version = Option.getOrElse(config.appVersion, () => serverPackageJson.version);
          const pkg = {
            name: serverPackageJson.name,
            repository: serverPackageJson.repository,
            bin: serverPackageJson.bin,
            type: serverPackageJson.type,
            version,
            engines: serverPackageJson.engines,
            files: serverPackageJson.files,
            dependencies,
          };

          const original = yield* fs.readFileString(packageJsonPath);
          yield* fs.writeFileString(backupPath, original);
          yield* fs.writeFileString(packageJsonPath, `${JSON.stringify(pkg, null, 2)}\n`);
          yield* Effect.log("[cli] Resolved package.json for publish");

          const iconBackups = yield* applyPublishIconOverrides(repoRoot, serverDir);
          return { iconBackups };
        }),
        // Use: npm publish
        () =>
          Effect.gen(function* () {
            const args = ["publish", "--access", config.access, "--tag", config.tag];
            if (config.provenance) args.push("--provenance");
            if (config.dryRun) args.push("--dry-run");

            yield* Effect.log(`[cli] Running: npm ${args.join(" ")}`);
            yield* runCommand(
              makeShellSafeCommand("npm", [...args], {
                cwd: serverDir,
                stdout: config.verbose ? "inherit" : "ignore",
                stderr: "inherit",
              }),
            );
          }),
        // Release: restore
        (resource: { readonly iconBackups: ReadonlyArray<PublishIconBackup> }) =>
          Effect.gen(function* () {
            yield* restorePublishIconOverrides(resource.iconBackups).pipe(
              Effect.catch((error) =>
                Effect.logError(`[cli] Failed to restore publish icon overrides: ${String(error)}`),
              ),
            );
            yield* fs.rename(backupPath, packageJsonPath);
            if (config.verbose) yield* Effect.log("[cli] Restored original package.json");
          }),
      );
    }),
).pipe(Command.withDescription("Publish the server package to npm."));

// ---------------------------------------------------------------------------
// root command
// ---------------------------------------------------------------------------

const cli = Command.make("cli").pipe(
  Command.withDescription(`${APP_SERVER_NAME} build & publish CLI.`),
  Command.withSubcommands([buildCmd, publishCmd]),
);

Command.run(cli, { version: "0.0.0" }).pipe(
  Effect.scoped,
  Effect.provide([Logger.layer([Logger.consolePretty()]), NodeServices.layer]),
  NodeRuntime.runMain,
);
