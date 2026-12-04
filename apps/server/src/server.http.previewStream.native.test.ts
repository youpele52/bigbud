import { assert, it } from "@effect/vitest";
import { execFileSync } from "node:child_process";
import { vi } from "vitest";
import { waitForDeath } from "./ssh/sshOwnerProductionClient.fixture.ts";
import { mkdtemp, realpath, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { withProductionV2Owner } from "./provider/Layers/OpencodeV2/ServerManager.sshOwner.production.native.fixture.ts";
import { startPrivateSshd } from "./ssh/sshOwnerConnectionStates.live.fixture.ts";
import {
  registerSshOwnerProductionOwner,
  type SshOwnerProductionRegistration,
} from "./ssh/sshOwnerProductionRegistry.ts";
import { buildAppUnderTest, getHttpServerUrl, serverTestLayer } from "./server.test.helpers.ts";
import { serverHttpTestLayer } from "./server.test.http.ts";
import { issueWorkspacePreviewGrant } from "./ws/workspacePreviewGrant.ts";

// A real HTTP listener, production owner IPC and loopback sshd; never uses a user's SSH target.
it.layer(serverTestLayer)("production Direct SSH HTTP stream", (it) => {
  it.effect.skipIf(process.env.BIGBUD_TEST_PREVIEW_STREAM !== "1")(
    "uses one open and closes on full, ranged and refused responses",
    () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();
        const base = yield* getHttpServerUrl("/api/workspace-file-preview");
        yield* Effect.promise(async () => {
          const cwd = await realpath(await mkdtemp(join(tmpdir(), "bigbud-preview-stream-")));
          try {
            const sshd = await startPrivateSshd(cwd);
            await withProductionV2Owner(sshd.target, 1, async ({ handle, targets }) => {
              const { descriptor } = targets[0]!;
              assert.isTrue(handle.capabilities?.has("workspace.previewStream"));
              const bound = handle.target(descriptor, { signal: undefined });
              const trust = await bound.inspectTrust();
              if (trust.state === "approvalRequired") await bound.approveTrust(trust.challenge);
              const calls: string[] = [];
              const registration: SshOwnerProductionRegistration = {
                descriptorFor: async () => descriptor,
                handle: {
                  capabilities: handle.capabilities,
                  ownerEpoch: handle.ownerEpoch,
                  state: handle.state,
                  target: (...args) => {
                    const client = handle.target(...args);
                    return {
                      ...client,
                      readSshOwnerWorkspaceFile: (input, signal) => {
                        calls.push(input.kind);
                        return client.readSshOwnerWorkspaceFile(input, signal);
                      },
                    };
                  },
                },
              };
              const release = registerSshOwnerProductionOwner(registration);
              try {
                const bytes = Buffer.alloc(2_000_123);
                for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
                const ref = {
                  cwd,
                  relativePath: "outside project.mp4",
                  executionTargetId: descriptor.targetId,
                };
                await writeFile(join(cwd, ref.relativePath), bytes);
                const url = new URL(base);
                url.search = new URLSearchParams({
                  ...ref,
                  grant: issueWorkspacePreviewGrant(ref),
                }).toString();
                for (const [range, start, end, status] of [
                  [undefined, 0, bytes.length, 200],
                  ["bytes=123-1000002", 123, 1000003, 206],
                  [`bytes=${bytes.length}-`, 0, 0, 416],
                ] as const) {
                  const response = await fetch(url, range ? { headers: { range } } : {});
                  assert.equal(
                    response.status,
                    status,
                    status === response.status ? "" : await response.text(),
                  );
                  if (status !== 416)
                    assert.isTrue(
                      Buffer.from(await response.arrayBuffer()).equals(bytes.subarray(start, end)),
                    );
                  else await response.text();
                }
                // HTTP can complete just before its request finalizer finishes the close RPC.
                assert.equal(calls.filter((v) => v === "streamOpen").length, 3);
                await vi.waitFor(() =>
                  assert.equal(calls.filter((v) => v === "streamClose").length, 3),
                );
                assert.isFalse(calls.includes("range"));
                const missing = { ...ref, relativePath: "removed.png" };
                const unavailable = new URL(base);
                unavailable.search = new URLSearchParams({
                  ...missing,
                  grant: issueWorkspacePreviewGrant(missing),
                }).toString();
                const failure = await fetch(unavailable);
                assert.equal(failure.status, 502);
                await failure.text();
                assert.equal(calls.filter((v) => v === "streamOpen").length, 4);
                assert.isFalse(calls.includes("range"));
                // Pause a sparse file much larger than the socket windows. While HTTP
                // is not consuming it the one SSH child must remain live, not finish
                // by buffering the rest of the file in the owner or Node.
                await truncate(join(cwd, ref.relativePath), 512 * 1024 * 1024);
                for (const stop of ["abort", "owner-loss"] as const) {
                  const controller = new AbortController();
                  const response = await fetch(url, { signal: controller.signal });
                  const reader = response.body!.getReader();
                  assert.isFalse((await reader.read()).done);
                  const pid = await vi.waitFor(() => {
                    const pids = execFileSync("/bin/ps", ["-axww", "-o", "pid=,comm=,args="], {
                      encoding: "utf8",
                      maxBuffer: 8 * 1024 * 1024,
                    })
                      .split("\n")
                      .filter(
                        (line) =>
                          line.includes(sshd.target.identityFile) &&
                          line.includes(" stream") &&
                          /^\s*\d+\s+(?:\/\S*\/)?ssh\s/.test(line),
                      )
                      .map((line) => Number(line.trim().split(/\s+/, 1)[0]));
                    assert.lengthOf(pids, 1);
                    return pids[0]!;
                  });
                  await bound.inspectTrust(); // A backpressured preview must not hold the IPC lane.
                  if (stop === "owner-loss") await Effect.runPromise(handle.shutdown());
                  else controller.abort();
                  await waitForDeath(pid);
                  if (stop === "abort")
                    await vi.waitFor(() =>
                      assert.equal(calls.filter((v) => v === "streamClose").length, 5),
                    );
                  controller.abort();
                  await reader.cancel().catch(() => undefined);
                }
                assert.equal(calls.filter((v) => v === "streamOpen").length, 6);
                assert.isFalse(calls.includes("range"));
              } finally {
                release();
              }
            });
          } finally {
            await rm(cwd, { force: true, recursive: true });
          }
        });
      }).pipe(Effect.provide(serverHttpTestLayer)),
    120_000,
  );
});
