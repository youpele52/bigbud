import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { supportsWorkspaceCopy, WORKSPACE_COPY_CHUNK_BYTES } from "./WorkspaceOwner.copy.ts";
import { Effect, Option } from "effect";
import { it, expect } from "vitest";

import { open, setup } from "../transfer/WorkspaceTransfer.databaseFixture.ts";
import { runWorkspaceCopy, workspaceCopyGrants } from "../transfer/WorkspaceTransfer.copy.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { workspaceRemoteMetadata } from "./WorkspaceRemoteMetadata.ts";
import {
  makeWorkspaceAgentReader,
  type WorkspaceReaderConnection,
} from "./WorkspaceAgentReader.ts";
import { executeWorkspaceOwner } from "./WorkspaceOwner.ts";
import type { Grant } from "./WorkspaceTaskAccess.types.ts";

// Two disposable scratch images, each containing the Linux Rust agent, its own
// synthetic machine-id and a writable /fixture owned by UID 65534. No SSH or network.
import {
  images,
  docker,
  nativeBinary,
  desktop,
  startDesktop,
  start,
} from "./WorkspaceLinuxOwners.fixture.ts";
const routes = [
  { from: "local", to: "local" },
  { from: "local", to: "linux" },
  { from: "linux", to: "local" },
  { from: "linux", to: "linux" },
] as const;
for (const { from, to } of routes) {
  const needsDesktop = from === "local" || to === "local";
  const needsLinux = from === "linux" || to === "linux";
  it.runIf(
    (!needsDesktop || !!nativeBinary) && (!needsLinux || (!!docker && images?.length === 2)),
  )(
    `brokers ${from} to ${to} via qualified Rust file owners without network access`,
    async () => {
      const root = await realpath(await mkdtemp(join(tmpdir(), "workspace-direction-")));
      const input =
        from === "local"
          ? randomBytes(WORKSPACE_COPY_CHUNK_BYTES + 37)
          : Buffer.from([0, 255, 1, 2, 3]);
      const sourceId = from === "local" ? "local" : "source";
      const destinationId = to === "local" ? "local" : "destination";
      const sourcePath = from === "local" ? join(root, "original") : "/fixture/original";
      const destinationRoot =
        to === "local" ? join(root, "destination") : from === "linux" ? "/fixture" : "/scratch";
      const destinationPath = `${destinationRoot}/output`;
      const owners = new Map<string, WorkspaceReaderConnection>();
      try {
        if (needsDesktop) owners.set("local", await startDesktop(root));
        if (from === "local") await writeFile(sourcePath, input);
        else owners.set("source", await start(images![0]!, "source"));
        if (to === "local") await mkdir(destinationRoot);
        else owners.set("destination", await start(images![1]!, "destination"));
        const a = owners.get(sourceId)!;
        const b = owners.get(destinationId)!;
        expect(supportsWorkspaceCopy(a.connection, "read")).toBe(true);
        expect(supportsWorkspaceCopy(b.connection, "create")).toBe(true);
        if (needsLinux) expect(a.owner.hostIdentity).not.toBe(b.owner.hostIdentity);
        const current = (id: string) => owners.get(id);
        const resolver = makeWorkspaceDestinationResolver({
          local: desktop,
          lookupRemote: (selector) =>
            Effect.succeed([
              owners.get("alias" in selector ? selector.alias : selector.executionTargetId)!.owner,
            ]),
          inspectRemote: (probe) => {
            const id = probe.owner.executionTargetId;
            const owner = current(id)!;
            return workspaceRemoteMetadata.inspect(
              {
                ...owner,
                connectionId: id,
                current: () => owner === current(id),
                check: () => Effect.succeed(undefined),
              },
              probe,
            );
          },
          currentRemote: current,
          projects: { getById: () => Effect.succeed(Option.none()) },
          catalog: {
            getStartupProjectCatalog: () => Effect.die("unexpected"),
            getProjectWorktreePaths: () => Effect.die("unexpected"),
          },
        });
        const resolve = async (id: string, path: string, scope: "file" | "subtree" = "file") => {
          const request = { target: { executionTargetId: id }, scope, path };
          const result = await Effect.runPromise(resolver.resolve(request));
          if (result.status !== "resolved") throw new Error(`metadata: ${result.status}`);
          return { request, destination: result.destination };
        };
        const source = await resolve(sourceId, sourcePath);
        const destination = await resolve(destinationId, destinationPath);
        const copy = (target: typeof destination, transferId: string) =>
          open(":memory:", async (sql, access) => {
            const pair = { source, destination: target, transferId };
            const task = await setup(sql, access, workspaceCopyGrants(pair));
            const submit = () =>
              runWorkspaceCopy(
                pair,
                task,
                { access, sql, current, resolver },
                new AbortController().signal,
              );
            const result = await submit();
            if (result.status === "copied") {
              expect(result.size).toBe(input.length);
              expect(result.version).toBe(createHash("sha256").update(input).digest("hex"));
              expect(await submit()).toEqual(result);
            }
            return result;
          });
        const first = await copy(destination, "initial");
        if (first.status === "denied" || first.status === "interrupted") {
          expect(to).toBe("linux");
          // OverlayFS can copy a lower directory up on the very first anonymous stage,
          // changing its birth time. Never relax the identity fence or replay the grant.
          const fresh = await resolve(destinationId, destinationPath);
          expect(fresh.destination.rootIdentity).not.toBe(destination.destination.rootIdentity);
          expect(fresh.destination.leafIdentity).toBeNull();
          expect(
            (
              await Effect.runPromise(
                resolver.revalidate(destination.request, destination.destination),
              )
            ).status,
          ).not.toBe("resolved");
          expect((await copy(fresh, "fresh-user-request")).status).toBe("copied");
        } else expect(first.status).toBe("copied");
        const file = await resolve(destinationId, destinationPath);
        const folder = await resolve(destinationId, destinationRoot, "subtree");
        const grants: Grant[] = [
          { destination: file.destination, operation: "inspect" },
          { destination: folder.destination, operation: "list" },
        ];
        await open(":memory:", async (sql, access) => {
          const task = await setup(sql, access, grants);
          const use = makeWorkspaceAgentReader(access, current);
          const signal = new AbortController().signal;
          const read = await use(grants[0]!, task, signal, (lease) =>
            executeWorkspaceOwner(
              lease,
              lease.binding,
              { kind: "read", maxBytes: 512 * 1024 },
              signal,
            ),
          );
          if (read.kind !== "read") throw new Error(`read: ${read.kind}`);
          expect(Buffer.from(read.bytes).equals(input)).toBe(true);
          if (from === "local") expect((await readFile(sourcePath)).equals(input)).toBe(true);
          if (to === "local") expect((await readFile(destinationPath)).equals(input)).toBe(true);
          const listing = await use(grants[1]!, task, signal, (lease) =>
            executeWorkspaceOwner(lease, lease.binding, { kind: "list", maxEntries: 20 }, signal),
          );
          expect(listing).toMatchObject({
            kind: "list",
            entries: [{ name: "output", kind: "file" }],
          });
          expect(
            (
              await Effect.runPromise(
                resolver.revalidate(destination.request, destination.destination),
              )
            ).status,
          ).not.toBe("resolved");
        });
      } finally {
        try {
          await Promise.all([...owners.values()].map((item) => item.connection.closeConfirmed()));
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      }
    },
    30000,
  );
}
