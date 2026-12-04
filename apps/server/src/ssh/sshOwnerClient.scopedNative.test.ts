import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { text } from "node:stream/consumers";
import { expect, it } from "vitest";

import { GRAPH_STAGE_SCRIPT } from "../remote-backend/deployment.fetch.ts";
import { makeDeploymentSshRunner } from "../remote-backend/deployment.ssh.ts";
import { deploymentForSshOwnerClient } from "./sshOwnerClient.deployment.ts";
import {
  approve,
  live,
  signal,
  withFixture,
  withOwner,
} from "./sshOwnerPickerProof.scopedNative.fixture.ts";

it.skipIf(!live)(
  "opens an advertised receive-pack only, without a writable Git channel",
  () =>
    withFixture(async (fixture) => {
      const repositoryPath = path.join(fixture.root, "receive.git");
      for (const dir of ["objects/info", "objects/pack", "refs/heads", "refs/tags"])
        await mkdir(path.join(repositoryPath, dir), { recursive: true, mode: 0o700 });
      const head = "ref: refs/heads/main\n";
      const config = "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = true\n";
      await writeFile(path.join(repositoryPath, "HEAD"), head, { mode: 0o600 });
      await writeFile(path.join(repositoryPath, "config"), config, { mode: 0o600 });
      const scope = {
        repositoryPath,
        sourceRef: "refs/heads/source",
        destinationRef: "refs/heads/main",
        sourceOid: "1".repeat(40),
      };
      await withOwner(
        fixture,
        { gitAdvertisementFixture: scope },
        async (owner, executionTargetId) => {
          await approve(owner);
          await expect(
            owner.openGitAdvertisement(
              { ...scope, destinationRef: "refs/heads/other", executionTargetId },
              signal(),
            ),
          ).rejects.toMatchObject({ code: "operationDenied" });
          const lease = await owner.openGitAdvertisement({ ...scope, executionTargetId }, signal());
          lease.pipes.stdin.end();
          const [stdout, stderr, exit] = await Promise.all([
            text(lease.pipes.stdout),
            text(lease.pipes.stderr),
            lease.exit,
          ]);
          expect(stdout).toContain("report-status");
          expect(stdout.endsWith("0000")).toBe(true);
          expect(stderr).toBe("");
          expect(exit).toEqual({ code: 0, signal: null });
          expect(await readFile(path.join(repositoryPath, "HEAD"), "utf8")).toBe(head);
          expect(await readFile(path.join(repositoryPath, "config"), "utf8")).toBe(config);
          expect(await readdir(path.join(repositoryPath, "refs/heads"))).toEqual([]);
        },
      );
    }),
  60_000,
);

it.skipIf(!live)(
  "creates one empty private deployment stage in the approved fixture only",
  () =>
    withFixture(async (fixture) => {
      const root = path.join(fixture.root, "deployment-graphs");
      await mkdir(root, { mode: 0o700 });
      const requestId = randomUUID();
      const architecture = process.arch === "arm64" ? "aarch64" : "x86_64";
      const action = {
        requestId,
        installName: `0.1.0-${architecture}-unknown-linux-gnu-${"a".repeat(16)}`,
        archiveSha256: "a".repeat(64),
        manifestSha256: "b".repeat(64),
      };
      const stagePath = path.join(root, `.staging-${requestId}`);
      const command = (manifestSha256: string) => ({
        command: "/bin/sh",
        args: [
          "-c",
          GRAPH_STAGE_SCRIPT,
          "sh",
          "begin",
          requestId,
          action.installName,
          action.archiveSha256,
          manifestSha256,
        ],
        timeoutMs: 60_000,
      });
      await withOwner(
        fixture,
        { deploymentStageFixture: { ...action, root } },
        async (owner, target) => {
          await approve(owner);
          const run = makeDeploymentSshRunner({
            kind: "owner",
            owner: deploymentForSshOwnerClient(owner, { fixtureStage: true }),
          });
          const begin = (manifestSha256: string) => run(target, command(manifestSha256), signal());
          await expect(begin("c".repeat(64))).rejects.toThrow("owner refused");
          expect(await readdir(root)).toEqual([]);
          await expect(begin(action.manifestSha256)).resolves.toMatchObject({
            code: 0,
            stdout: "staged\n",
          });
          expect((await stat(stagePath)).mode & 0o777).toBe(0o700);
          expect(await readdir(stagePath)).toEqual([]);
          await expect(begin(action.manifestSha256)).rejects.toThrow("owner refused");
          expect(await readdir(root)).toEqual([`.staging-${requestId}`]);
        },
      );
      const marker = path.join(stagePath, "existing-synthetic-marker");
      await writeFile(marker, "unchanged", { mode: 0o600 });
      await withOwner(
        fixture,
        { deploymentStageFixture: { ...action, root } },
        async (owner, target) => {
          const run = makeDeploymentSshRunner({
            kind: "owner",
            owner: deploymentForSshOwnerClient(owner, { fixtureStage: true }),
          });
          await expect(
            run(target, command(action.manifestSha256), signal()),
          ).resolves.toMatchObject({ code: 73 });
          expect(await readFile(marker, "utf8")).toBe("unchanged");
        },
        { reuseLauncher: true },
      );
    }),
  60_000,
);
