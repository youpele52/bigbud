import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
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

it.skipIf(!live).each(["store", "stale"] as const)(
  "binds manifest put to the exact acknowledged stage and live generation (%s)",
  (mode) =>
    withFixture(async (fixture) => {
      const root = path.join(fixture.root, "deployment-graphs");
      await mkdir(root, { mode: 0o700 });
      const requestId = randomUUID();
      const body = '{"fixture":"opaque-manifest"}\n';
      const manifestSha256 = createHash("sha256").update(body).digest("hex");
      const archiveSha256 = "a".repeat(64);
      const architecture = process.arch === "arm64" ? "aarch64" : "x86_64";
      const installName = `0.1.0-${architecture}-unknown-linux-gnu-${archiveSha256.slice(0, 16)}`;
      const stage = path.join(root, `.staging-${requestId}`);
      await withOwner(
        fixture,
        { deploymentStageFixture: { root, requestId, manifestSha256, archiveSha256, installName } },
        async (owner, target) => {
          await approve(owner);
          const run = makeDeploymentSshRunner({
            kind: "owner",
            owner: deploymentForSshOwnerClient(owner, { fixtureStage: true }),
          });
          const put = (text: string) =>
            run(
              target,
              {
                command: "/bin/sh",
                args: [
                  "-c",
                  GRAPH_STAGE_SCRIPT,
                  "sh",
                  "put",
                  requestId,
                  "manifest.json",
                  manifestSha256,
                ],
                stdin: { text },
                timeoutMs: 60_000,
              },
              signal(),
            );
          await expect(put(body)).rejects.toThrow("owner refused");
          await expect(
            run(
              target,
              {
                command: "/bin/sh",
                args: [
                  "-c",
                  GRAPH_STAGE_SCRIPT,
                  "sh",
                  "begin",
                  requestId,
                  installName,
                  archiveSha256,
                  manifestSha256,
                ],
                timeoutMs: 60_000,
              },
              signal(),
            ),
          ).resolves.toMatchObject({ code: 0 });
          if (mode === "stale") {
            await owner.connect();
            await expect(put(body)).rejects.toThrow("owner refused");
            expect(await readdir(stage)).toEqual([]);
            return;
          }
          await expect(put("not the approved digest")).rejects.toThrow("owner refused");
          expect(await readdir(stage)).toEqual([]);
          await expect(put(body)).resolves.toMatchObject({ code: 0, stdout: "manifest-stored\n" });
          await expect(put(body)).rejects.toThrow("owner refused");
          const file = path.join(stage, "manifest.json");
          expect(await readFile(file, "utf8")).toBe(body);
          expect((await stat(file)).mode & 0o777).toBe(0o600);
          expect(await readdir(root)).toEqual([`.staging-${requestId}`]);
        },
      );
    }),
  60_000,
);
