import { assert, it } from "@effect/vitest";
import { readFile } from "node:fs/promises";
import { Effect } from "effect";
import type { SshOwnerClientWorkspaceClient } from "./ssh/sshOwnerClient.client.workspace.ts";
import {
  registerSshOwnerProductionOwner,
  type SshOwnerProductionRegistration,
} from "./ssh/sshOwnerProductionRegistry.ts";
import { buildAppUnderTest, getHttpServerUrl, serverTestLayer } from "./server.test.helpers.ts";
import { issueWorkspacePreviewGrant } from "./ws/workspacePreviewGrant.ts";
import { serverHttpTestLayer } from "./server.test.http.ts";

it.layer(serverTestLayer)("Direct SSH binary previews", (it) => {
  it.effect("serves a complete PNG and exact PDF/video ranges through the selected owner", () =>
    Effect.gen(function* () {
      const bytes = yield* Effect.promise(() =>
        readFile(new URL("../../../docs/images/screenshot-chat.png", import.meta.url)),
      );
      assert.isAbove(bytes.length, 512 * 1024);
      const executionTargetId = "ssh:host=fixture&auth=ssh-key&transport=direct-ssh";
      const cwd = "/home/fixture";
      const paths = new Set<string>();
      const pendingRead = Promise.withResolvers<void>();
      const cancelledRead = Promise.withResolvers<void>();
      const read: SshOwnerClientWorkspaceClient["readSshOwnerWorkspaceFile"] = async (
        input,
        signal,
      ) => {
        if (input.kind !== "range") throw new Error("Expected a range read");
        assert.equal(input.workspaceRoot, cwd);
        assert.equal(input.executionTargetId, executionTargetId);
        paths.add(input.relativePath);
        if (input.relativePath === "unavailable.pdf") throw new Error("owner refused file read");
        if (input.relativePath === "cancel.mp4" && input.maxBytes > 0) {
          if (!signal) throw new Error("Missing cancellation signal");
          signal.addEventListener("abort", () => cancelledRead.resolve(), { once: true });
          pendingRead.resolve();
          await cancelledRead.promise;
          signal.throwIfAborted();
        }
        const end = input.offset + Math.min(input.maxBytes, 90_000);
        return {
          data: bytes.subarray(input.offset, end),
          sizeBytes: bytes.length,
          truncated: end < bytes.length,
        };
      };
      yield* buildAppUnderTest();
      const release = registerSshOwnerProductionOwner({
        handle: { state: () => "open", target: () => ({ readSshOwnerWorkspaceFile: read }) },
        descriptorFor: async () => ({ targetId: executionTargetId, kind: "structured" }),
      } as unknown as SshOwnerProductionRegistration);
      yield* Effect.addFinalizer(() => Effect.sync(release));
      const granted = (file: string) => {
        const ref = { cwd, relativePath: file, executionTargetId };
        return new URLSearchParams({ ...ref, grant: issueWorkspacePreviewGrant(ref) });
      };
      const denied = granted("selected.png");
      denied.set("relativePath", "other.png");
      const deniedUrl = yield* getHttpServerUrl(`/api/workspace-file-preview?${denied}`);
      assert.equal((yield* Effect.promise(() => fetch(deniedUrl))).status, 403);
      assert.isFalse(paths.has("other.png"));
      for (const [file, type, range] of [
        ["Screenshot with spaces.png", "image/png", undefined],
        ["report.pdf", "application/pdf", "bytes=-1234"],
        ["recording.mp4", "video/mp4", "bytes=17-600000"],
      ] as const) {
        const query = granted(file);
        const url = yield* getHttpServerUrl(`/api/workspace-file-preview?${query}`);
        const response = yield* Effect.promise(() =>
          fetch(url, range ? { headers: { range } } : {}),
        );
        const start =
          range === undefined ? 0 : range.startsWith("bytes=-") ? bytes.length - 1234 : 17;
        const end = file.endsWith("mp4") ? 600001 : bytes.length;
        assert.equal(response.status, range ? 206 : 200);
        assert.equal(response.headers.get("content-type"), type);
        assert.equal(response.headers.get("content-length"), String(end - start));
        assert.equal(
          response.headers.get("content-range"),
          range ? `bytes ${start}-${end - 1}/${bytes.length}` : null,
        );
        assert.isTrue(
          Buffer.from(yield* Effect.promise(() => response.arrayBuffer())).equals(
            bytes.subarray(start, end),
          ),
        );
        assert.isTrue(paths.has(file));
      }
      for (const [file, status] of [
        ["../outside.png", 400],
        ["unavailable.pdf", 502],
      ] as const) {
        const query = granted(file);
        const url = yield* getHttpServerUrl(`/api/workspace-file-preview?${query}`);
        const response = yield* Effect.promise(() => fetch(url));
        assert.equal(response.status, status);
        assert.isNotEmpty(yield* Effect.promise(() => response.text()));
      }
      assert.isFalse(paths.has("../outside.png"));
      const query = granted("cancel.mp4");
      const url = yield* getHttpServerUrl(`/api/workspace-file-preview?${query}`);
      const pastEnd = yield* Effect.promise(() =>
        fetch(url, { headers: { range: `bytes=${bytes.length}-` } }),
      );
      assert.equal(pastEnd.status, 416);
      assert.equal(pastEnd.headers.get("content-range"), `bytes */${bytes.length}`);
      yield* Effect.promise(async () => {
        const controller = new AbortController();
        const request = fetch(url, { signal: controller.signal })
          .then((r) => r.arrayBuffer())
          .catch(() => undefined);
        try {
          await pendingRead.promise;
          controller.abort();
          await cancelledRead.promise;
          await request;
        } finally {
          controller.abort();
        }
      });
    }).pipe(Effect.provide(serverHttpTestLayer)),
  );
});
