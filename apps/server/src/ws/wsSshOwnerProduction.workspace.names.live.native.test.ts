import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, it } from "vitest";

import { initializeProductionSshGuardedWriteJournal } from "../persistence/Layers/SshOwnerGuardedWriteJournal.ts";
import { withProductionV2Owner } from "../provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { enabled, record, startPrivateSshd } from "../ssh/sshOwnerConnectionStates.live.fixture.ts";
import { storageScope } from "../ssh/sshOwnerPickerProof.integration.testUtils.ts";
import type { SshOwnerProductionRegistration } from "../ssh/sshOwnerProductionRegistry.ts";
import { unsupportedWorkspaceMutations } from "../workspace-runtime/Services/WorkspaceMutations.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import { withWsSshOwnerProductionWorkspace } from "./wsSshOwnerProduction.workspace.ts";

/**
 * E4a live run on the Phase 7 loopback harness (see `sshOwnerConnectionStates.live.fixture.ts`;
 * its own sshd, keys and known_hosts, never `~/.ssh`): a real production owner previews and
 * saves a file whose name has spaces, Unicode and shell syntax through real OpenSSH and the
 * login shell, and reports a read-only file from the host's own `test -w`.
 */
const NAME = "My Notes ü — $(x).txt";
const pathsLayer = WorkspacePathsLive.pipe(Layer.provide(NodeServices.layer));
const refuse = () => Effect.die(new Error("default runtime reached"));
const base: WorkspaceRuntimeShape = {
  files: {
    listDirectory: refuse,
    readFilePreview: refuse,
    readFileRange: refuse,
    writeFile: refuse,
  },
  search: { searchEntries: refuse, searchFileContents: refuse },
  watch: { watchDirectory: refuse },
};

it.skipIf(!enabled)(
  "saves a tricky name over real SSH and reports host write checks",
  { timeout: 120_000 },
  async () => {
    const sshd = await startPrivateSshd(`${process.env.BIGBUD_TEST_SSH_OWNER_LIVE_DIR!}-e4a`);
    const state = await mkdtemp(path.join(tmpdir(), "bb-e4a-journal-"));
    try {
      await storageScope(path.join(state, "state.sqlite"), (sql) =>
        Effect.gen(function* () {
          const journal = yield* initializeProductionSshGuardedWriteJournal(sql);
          yield* Effect.promise(() =>
            withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
              const { descriptor, cwd } = targets[0]!;
              const bound = handle.target(descriptor, { signal: undefined });
              const trust = await bound.inspectTrust();
              if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
              const registration = {
                handle,
                descriptorFor: async () => descriptor,
              } as unknown as SshOwnerProductionRegistration;
              const files = Effect.runSync(
                withWsSshOwnerProductionWorkspace(
                  { workspaceRuntime: base, workspaceMutations: unsupportedWorkspaceMutations },
                  { read: () => registration, journal },
                )!.workspaceRuntime.pipe(Effect.provide(pathsLayer)),
              ).files;
              const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
              const at = (relativePath: string) => ({
                executionTargetId: descriptor.targetId,
                cwd,
                relativePath,
              });

              await mkdir(path.join(cwd, "it's a folder"));
              const relativePath = `it's a folder/${NAME}`;
              await writeFile(path.join(cwd, relativePath), "before\n");
              const preview = await run(files.readFilePreview(at(relativePath)));
              expect(preview).toMatchObject({ contents: "before\n", edit: { mode: "guarded" } });
              const saved = await run(
                files.writeFile({
                  ...at(relativePath),
                  contents: "after ü\n",
                  expectedSha256: preview.sha256!,
                  operationId: randomUUID(),
                }),
              );
              const onDisk = await readFile(path.join(cwd, relativePath), "utf8");
              const siblings = await readdir(path.join(cwd, "it's a folder"));
              expect(saved).toMatchObject({ resultSha256: expect.any(String) });
              expect(onDisk).toBe("after ü\n");
              expect(siblings).toEqual([NAME]);

              await writeFile(path.join(cwd, "read only.txt"), "x");
              await chmod(path.join(cwd, "read only.txt"), 0o444);
              const readOnly = await run(files.readFilePreview(at("read only.txt")));
              expect(readOnly.edit).toMatchObject({ mode: "readOnly", reason: "fileNotWritable" });
              await record({
                kind: "e4a-names",
                saved: onDisk === "after ü\n",
                siblings: siblings.length,
                readOnlyReason: readOnly.edit?.reason ?? "none",
              });
            }),
          );
        }),
      );
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  },
);
